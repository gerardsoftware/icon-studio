// Resolves a recipe in any runtime: validates it, loads every image it references through a `RecipeSource`, and
// inlines them. `loadAndResolveRecipe` reads from disk in Node; `resolveRecipeFromMemory` reads from a file map.

import { Effect, Schema } from 'effect';

import type { IoError } from '#errors';
import { AssetError, RecipeError } from '#errors';
import { canonicalJson, decodeDataUrl, digestSha256, encodeBase64, sha256Hex } from './encoding.ts';
import { readRasterSize } from './image-size.ts';
import { AllTargets, getDataUrlMimeType, getSourceKind, listLayerEntries, decode } from './schema.ts';
import type {
  AppearanceMode,
  EnclosurePolicy,
  IconAssets,
  IconConfigV1,
  ImageLayerSpec,
  LayerSpec,
  NativeRecipe,
  TargetName,
} from './schema.ts';
import { prepareVector } from '#renderer/open-pencil';
import { composeGlassSvg, ensureSvgDimensions, synthesizeBackgroundSvg, validateSvg } from './svg.ts';
import type { ValidatedSvg, VectorArtwork } from './svg.ts';
import { compileDocument, isDocument, parseRecipeDocument } from './document.ts';
import { IconDocumentSchema } from './document-schema.ts';
import { selectTargetDesign, selectVariant, selectDarkDesign } from './variants.ts';
import type { VariantSlot } from './variants.ts';
export { selectDarkDesign };
import type { TargetPlan } from './target.ts';
import { planTarget, sharedGlassGroups } from './target.ts';

export { canonicalJson };

/** The image behind a layer `src`, with the scale Liquid Composer gives it when `layout.scale` is unset. */
export type LayerAsset =
  | {
      readonly kind: 'svg';
      readonly svg: ValidatedSvg;
      /** Rendering copy only. Original dimensions and markup still drive layout and recipe edits. */
      readonly vector?: VectorArtwork;
      readonly defaultScale: number;
    }
  | {
      readonly kind: 'raster';
      readonly mimeType: string;
      readonly width: number;
      readonly height: number;
      readonly defaultScale: number;
    };

export interface ResolvedDesign {
  /** The native recipe with every file `src` replaced by inline SVG markup or a raster data URL. */
  readonly recipe: NativeRecipe;
  /** Image info keyed by layer path, such as `layers.0` or `layers.1.layers.2`. */
  readonly layerAssets: Readonly<Record<string, LayerAsset>>;
  readonly assets: {
    readonly background?: ValidatedSvg;
    readonly fallback?: ValidatedSvg;
    readonly backgroundRaster?: { readonly src: string; readonly width: number; readonly height: number };
    readonly favicon?: ValidatedSvg;
    readonly monochrome?: ValidatedSvg;
    readonly foregroundLayer?: string;
  };
}

/** A recipe whose files are read, validated and inlined, ready to render in a browser. */
export interface ResolvedRecipe extends ResolvedDesign {
  readonly sourcePath: string;
  readonly baseDir: string;
  readonly format: 'wrapped' | 'native';
  readonly config: IconConfigV1;
  readonly dark?: ResolvedDesign;
  readonly variants?: Readonly<Record<string, ResolvedDesign>>;
  readonly pwaManifest?: Readonly<Record<string, Schema.Json>>;
  readonly targetBackgrounds: Readonly<Partial<Record<TargetName, ValidatedSvg>>>;
  readonly hashes: {
    /** SHA-256 of the recipe file. */
    readonly recipe: string;
    /** SHA-256 of each referenced file, keyed by its path relative to the recipe directory. */
    readonly files: Readonly<Record<string, string>>;
  };
  readonly warnings: ReadonlyArray<string>;
}

/** A file a recipe references, read by a `RecipeSource`. */
export interface SourceFile {
  /** The path relative to the recipe directory, with `/` separators, as recorded in `hashes.files`. */
  readonly key: string;
  /** How errors name the file, such as its absolute path. */
  readonly label: string;
  readonly bytes: Uint8Array;
}

/** Where a recipe comes from and how to read the files it references. */
export interface RecipeSource {
  readonly sourcePath: string;
  readonly baseDir: string;
  /** The recipe file's bytes, hashed into `hashes.recipe`. */
  readonly recipeBytes: Uint8Array;
  readonly readFile: (source: string) => Effect.Effect<SourceFile, IoError>;
}

/** Parses recipe JSON, failing with a `RecipeError` that names `sourcePath`. */
export function parseRecipeJson(bytes: Uint8Array, sourcePath: string): Effect.Effect<unknown, RecipeError> {
  return Effect.try({
    try: () => JSON.parse(new TextDecoder().decode(bytes)) as unknown,
    catch: (cause) =>
      new RecipeError({
        message: `${sourcePath}: Invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
        issues: [{ path: '(root)', message: 'Invalid JSON', code: 'invalid_json' }],
        filePath: sourcePath,
      }),
  });
}

/** Validates a parsed recipe document and loads and validates every image it references from `source`. */
export const resolveRecipe = Effect.fn('resolveRecipe')(function* (
  raw: unknown,
  source: RecipeSource,
): Effect.fn.Return<ResolvedRecipe, RecipeError | AssetError | IoError> {
  const { sourcePath, baseDir } = source;

  const files: Record<string, string> = {};
  const warnings: Array<string> = [];
  const loader = createLoader(source, files);
  const { config, format } = yield* Effect.gen(function* () {
    if (!isDocument(raw)) {
      return yield* parseRecipeDocument(raw, sourcePath);
    }
    const document = yield* decode(IconDocumentSchema, raw, '', sourcePath);
    const sources = new Map<string, string>();
    for (const [key, entry] of Object.entries(document.assets ?? {})) {
      const path = 'assets.' + key;
      if ('svg' in entry && getSourceKind(entry.svg) !== 'svg') {
        return yield* Effect.fail(assetError(path, path, 'Expected inline SVG markup', 'svg_not_svg'));
      }
      const src = 'svg' in entry ? entry.svg : entry.src;
      if (!sources.has(src)) {
        sources.set(src, (yield* loader.loadImage(src, path)).src);
      }
    }
    // Variants can style a linked image even when the base layer has no style edits.
    // The loader caches these reads for the resolved designs below.
    const pending = document.layers.map((node, i) => ({ node, path: `layers.${i}` }));
    for (const { node, path } of pending) {
      if (node.type === 'group') {
        pending.push(...node.layers.map((child, i) => ({ node: child, path: `${path}.layers.${i}` })));
      } else if ('src' in node && !sources.has(node.src)) {
        sources.set(node.src, (yield* loader.loadImage(node.src, `${path}.src`)).src);
      }
    }
    return yield* compileDocument(document, sources, sourcePath);
  });
  const loadDesign = Effect.fnUntraced(function* (
    recipe: NativeRecipe,
    assets: IconAssets | undefined,
    prefix: string,
  ) {
    const layerAssets: Record<string, LayerAsset> = {};
    const resolveImage = Effect.fnUntraced(function* (layer: ImageLayerSpec, layerPath: string) {
      if (layer.src === undefined) {
        return layer;
      }
      const scopedPath = format === 'native' ? layerPath : `${prefix}recipe.${layerPath}`;
      const image = yield* loader.loadImage(layer.src, `${scopedPath}.src`);
      const asset = image.asset;
      layerAssets[layerPath] = asset;
      if (asset.kind === 'svg') {
        warnings.push(...asset.svg.warnings);
      }
      return { ...layer, src: image.src };
    });
    const layers = yield* Effect.forEach(recipe.layers ?? [], (layer, index) =>
      Effect.gen(function* (): Effect.fn.Return<LayerSpec, AssetError | IoError> {
        if (layer.type !== 'group') {
          return yield* resolveImage(layer, `layers.${index}`);
        }
        if (!layer.layers) {
          return layer;
        }
        const children = yield* Effect.forEach(layer.layers, (child, childIndex) =>
          resolveImage(child, `layers.${index}.layers.${childIndex}`),
        );
        return { ...layer, layers: children };
      }),
    );
    const loadAsset = (path: string | undefined, key: string) =>
      path === undefined ? Effect.succeed(undefined) : loader.loadSvg(path, `${prefix}assets.${key}`);
    const plate =
      assets?.background === undefined
        ? undefined
        : yield* loader.loadPlate(assets.background, `${prefix}assets.background`);
    const fallback = assets?.fallback
      ? (yield* loader.loadPlate(assets.fallback, `${prefix}assets.fallback`)).svg
      : undefined;
    const background = plate?.svg;
    const backgroundRaster = plate?.raster;
    const favicon = yield* loadAsset(assets?.favicon, 'favicon');
    const useMonochrome = prefix === '' && config.androidThemed !== 'off' && config.androidThemed !== 'logo';
    const monochrome = useMonochrome ? yield* loadAsset(assets?.monochrome, 'monochrome') : undefined;
    for (const svg of [background, fallback, favicon, monochrome]) {
      if (svg) {
        warnings.push(...svg.warnings);
      }
    }
    return {
      recipe: stripArtwork({ ...recipe, ...(recipe.layers && { layers }) }),
      layerAssets,
      assets: {
        ...(background && { background }),
        ...(fallback && { fallback }),
        ...(backgroundRaster && { backgroundRaster }),
        ...(favicon && { favicon }),
        ...(monochrome && { monochrome }),
        ...(assets?.foregroundLayer !== undefined && { foregroundLayer: assets.foregroundLayer }),
      },
    };
  });
  const primary = yield* loadDesign(config.recipe, config.assets, '');
  const dark =
    !config.variants && config.dark ? yield* loadDesign(config.dark.recipe, config.dark.assets, 'dark.') : undefined;
  const variants: Record<string, ResolvedDesign> = {};
  for (const [id, entry] of Object.entries(config.variants ?? {})) {
    if (entry.design) {
      variants[id] = yield* loadDesign(entry.design.recipe, entry.design.assets, `variants.${id}.`);
    }
  }

  const template = config.targets?.pwa?.manifest;
  let pwaManifest = typeof template === 'object' ? template : undefined;
  if (typeof template === 'string') {
    const file = yield* loader.readSource(template);
    const json = yield* parseRecipeJson(file.bytes, file.label);
    pwaManifest = yield* decode(Schema.JsonObject, json, 'targets.pwa.manifest.', file.label);
  }

  const targetBackgrounds: Partial<Record<TargetName, ValidatedSvg>> = {};
  for (const target of AllTargets) {
    const targetBackground = config.targets?.[target]?.background;
    if (typeof targetBackground !== 'object' || !('src' in targetBackground)) {
      continue;
    }
    targetBackgrounds[target] = yield* loader.loadSvg(targetBackground.src, `targets.${target}.background.src`);
  }
  for (const svg of Object.values(targetBackgrounds)) {
    if (svg) {
      warnings.push(...svg.warnings);
    }
  }

  return {
    sourcePath,
    baseDir,
    format,
    config,
    ...primary,
    ...(dark && { dark }),
    ...(config.variants && { variants }),
    targetBackgrounds,
    ...(pwaManifest && { pwaManifest }),
    hashes: { recipe: yield* sha256(source.recipeBytes), files },
    warnings: [...new Set(warnings)],
  };
});

/**
 * Returns the pure Liquid Composer recipe, without compiler fields. With `embedAssets` (the default) every
 * file `src` is inlined so the recipe works anywhere; without it, `src` values are kept as written.
 */
export function exportNativeRecipe(
  resolved: ResolvedRecipe,
  options: { readonly embedAssets?: boolean } = {},
): NativeRecipe {
  const recipe = options.embedAssets === false ? resolved.config.recipe : resolved.recipe;
  return stripArtwork(recipe);
}

function renderImage({ artwork, id, src, ...layer }: ImageLayerSpec, embed?: (src: string) => string) {
  return src ? { ...layer, src: embed ? embed(src) : src } : layer;
}

/** Editor metadata is never part of a renderer's composition. */
export function stripArtwork(recipe: NativeRecipe, embed?: (src: string) => string): NativeRecipe {
  if (!recipe.layers) {
    return recipe;
  }
  return {
    ...recipe,
    layers: recipe.layers.map((layer) => {
      if (layer.type !== 'group') {
        return renderImage(layer, embed);
      }
      const { id: _id, layers, ...group } = layer;
      return { ...group, layers: layers?.map((child) => renderImage(child, embed)) };
    }),
  };
}

export interface VariantRequest {
  /** The target whose overrides apply. Without one, the recipe renders as written. */
  readonly target?: TargetName;
  /** Output edge in pixels, 16 to 4096. */
  readonly size: number;
  readonly appearance?: AppearanceMode;
  /** Renders the authored colors for a design. Dark reuses Default when no Dark design exists. */
  readonly design?: 'default' | 'dark';
  /** A direct preview selection takes precedence over the output assignment. */
  readonly variant?: string;
  readonly slot?: Exclude<VariantSlot, 'monochrome'>;
  readonly enclosure?: EnclosurePolicy;
  /** Turns off refraction and background blur, for targets that must stay legible at small sizes. */
  readonly disableRefractionAndBlur?: boolean;
  /** Base scale for Android adaptive layers or fallback scale for other targets. */
  readonly defaultForegroundScale?: number;
  /** When false, renders only the full-bleed background plate. Defaults to true. */
  readonly includeLayers?: boolean;
}

/** One render: the recipe to draw and the render options. */
export interface RenderVariant {
  readonly target: TargetName | undefined;
  readonly size: number;
  readonly mode: AppearanceMode;
  /** When true, Liquid Composer skips its plate, squircle mask and rim, leaving transparent surroundings. */
  readonly bare: boolean;
  readonly flat?: boolean;
  readonly enclosure: EnclosurePolicy;
  readonly adaptDarkArtwork?: boolean;
  readonly recipe: NativeRecipe;
  /** SHA-256 of everything that affects the pixels; equal keys render identical images. */
  readonly variantKey: string;
  readonly warnings: ReadonlyArray<string>;
}

// The name of the flat layer that carries an SVG plate. Liquid Composer layer names are unique.
const PlateLayerName = 'Icon Studio Plate';

/** Applies a target's overrides and enclosure policy, producing the recipe and render options for one image. */
export function deriveRenderVariant(resolved: ResolvedRecipe, request: VariantRequest): RenderVariant {
  const hasAuthoredDesigns =
    resolved.variants !== undefined || resolved.dark !== undefined || resolved.config.androidThemed !== undefined;
  const useDark =
    request.design === 'dark' || (request.design === undefined && request.appearance === 'dark' && hasAuthoredDesigns);
  const slot = useDark ? 'dark' : (request.slot ?? (request.target === 'pwa' ? 'standard' : undefined));
  const source =
    request.variant === undefined
      ? selectTargetDesign(resolved, request.target, slot)
      : selectVariant(resolved, request.variant);
  const authored = request.design !== undefined || useDark || (hasAuthoredDesigns && request.appearance === undefined);
  const appearance = authored ? 'default' : request.appearance;
  const plan = planTarget(source, request.target, {
    ...(appearance && { appearance }),
    slot: request.slot === undefined && !useDark ? undefined : slot,
    ...(request.enclosure && { enclosure: request.enclosure }),
    ...(request.disableRefractionAndBlur !== undefined && {
      disableRefractionAndBlur: request.disableRefractionAndBlur,
    }),
    ...(request.defaultForegroundScale !== undefined && { defaultForegroundScale: request.defaultForegroundScale }),
    ...(request.includeLayers !== undefined && { includeLayers: request.includeLayers }),
  });

  const plateSvg = (() => {
    if (plan.plate.kind === 'none' || plan.enclosure === 'transparent') {
      return undefined;
    }
    if (plan.plate.kind === 'svg') {
      return plan.plate.svg.content;
    }
    // A squircle keeps the renderer's own plate. Other shapes clip the full-bleed composition.
    return plan.enclosure === 'squircle' ? undefined : synthesizeBackgroundSvg(plan.background, plan.appearance);
  })();
  const plateLayer: ReadonlyArray<LayerSpec> =
    plateSvg === undefined
      ? []
      : [
          {
            name: getUniqueName(PlateLayerName, plan.layers),
            src: plateSvg,
            layout: { x: 0, y: 0, scale: 100 },
            liquidGlass: { enabled: false },
          },
        ];

  const recipe: NativeRecipe = {
    ...(source.recipe.name !== undefined && { name: source.recipe.name }),
    appearance: plan.appearance,
    ...(plan.plate.kind !== 'none' && plan.background && { background: plan.background }),
    layers: [...renderLayersWithGlass(source, plan), ...plateLayer],
  };
  const bare = plan.enclosure !== 'squircle' || plan.plate.kind === 'none';
  const flat = plan.flat && !bare;
  const mode = plan.appearance;
  const adaptDarkArtwork = !authored && plan.plate.kind === 'synthesized';
  const { name: _name, ...pixels } = recipe;
  const variantKey = sha256Hex(
    canonicalJson({ recipe: pixels, size: request.size, mode, enclosure: plan.enclosure, flat, adaptDarkArtwork }),
  );

  return {
    target: request.target,
    size: request.size,
    mode,
    bare,
    flat,
    enclosure: plan.enclosure,
    adaptDarkArtwork,
    recipe,
    variantKey,
    warnings: plan.warnings,
  };
}

function renderLayersWithGlass(resolved: ResolvedRecipe, plan: TargetPlan) {
  const groups = sharedGlassGroups(resolved, plan);
  if (!groups.size) {
    return plan.layers;
  }
  const layers = [...plan.layers];
  // Replace from the back to keep the original asset indices valid.
  for (const [start, { name, members, first, sameLayout }] of [...groups].sort(([a], [b]) => b - a)) {
    // Keep common transforms outside the SVG so dragging a folder can reuse its cached raster.
    const visible = members.filter((layer) => layer.visible !== false);
    // A full-bleed intermediate SVG clips strokes before the common transform can shrink them.
    const liftLayout =
      sameLayout &&
      !members.some((layer, i) => {
        const asset = resolved.layerAssets['layers.' + (start + i)];
        return layer.visible !== false && asset?.kind === 'svg' && asset.vector?.padding;
      });
    const box = first.layout;
    const paint = canonicalJson(first.fill ?? {});
    // A gradient uses each layer's own canvas, so it can only be lifted through a shared transform.
    const sameFill =
      (liftLayout || first.fill?.type !== 'gradient') &&
      visible.every((layer) => canonicalJson(layer.fill ?? {}) === paint);
    const canvas = { scale: 100, x: 0, y: 0 };
    const shapes = members.map((layer) => ({
      ...layer,
      layout: liftLayout ? canvas : layer.layout,
      fill: sameFill ? undefined : layer.fill,
    }));
    layers.splice(start, members.length, {
      name,
      src: composeGlassSvg(shapes, resolved, start),
      layout: liftLayout ? box : canvas,
      liquidGlass: first.liquidGlass,
      fill: sameFill ? first.fill : undefined,
    });
  }
  return layers;
}

function getUniqueName(base: string, layers: ReadonlyArray<LayerSpec>) {
  const names = new Set(listLayerEntries({ layers }).map(({ layer }) => layer.name?.trim()));
  let name = base;
  for (let index = 2; names.has(name); index++) {
    name = `${base} ${index}`;
  }
  return name;
}

function sha256(bytes: Uint8Array) {
  return Effect.promise(() => digestSha256(bytes));
}

// Liquid Composer's defaults when it cannot read an image's natural size.
const UnknownSvgScale = 80;
const UnknownRasterScale = 100;

/** Liquid Composer's default `layout.scale`: the image's longer side relative to the 1024 canvas. */
export function getDefaultScale(width: number, height: number, fallback: number) {
  if (!(width > 0 && height > 0)) {
    return fallback;
  }
  const scale = Math.round((Math.max(width, height) / 1024) * 100 * 1000) / 1000;
  return Math.min(400, Math.max(1, scale));
}

function assetError(assetPath: string, field: string, message: string, code: string) {
  return new AssetError({ message: `${field}: ${message}`, assetPath, issues: [{ path: field, message, code }] });
}

/** The lowercase extension of a path's last segment, with its dot, or an empty string. */
export function getExtension(source: string) {
  const name = source.slice(source.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function decodeData(input: string, field: string) {
  return Effect.try({
    try: () => decodeDataUrl(input),
    catch: (cause) =>
      assetError(
        field,
        field,
        `Invalid data: URL: ${cause instanceof Error ? cause.message : String(cause)}`,
        'invalid_data_url',
      ),
  });
}

function createLoader(source: RecipeSource, files: Record<string, string>) {
  const readSource = Effect.fnUntraced(function* (path: string) {
    const file = yield* source.readFile(path);
    files[file.key] = yield* sha256(file.bytes);
    return file;
  });

  const loadSvg = Effect.fnUntraced(function* (
    input: string,
    field: string,
  ): Effect.fn.Return<ValidatedSvg, AssetError | IoError> {
    const kind = getSourceKind(input);
    if (kind === 'svg') {
      return yield* validateSvg(input, field);
    }
    if (kind === 'data') {
      if (getDataUrlMimeType(input) !== 'image/svg+xml') {
        return yield* Effect.fail(assetError(field, field, 'Expected an SVG data: URL', 'svg_not_svg'));
      }
      const bytes = yield* decodeData(input, field);
      return yield* validateSvg(new TextDecoder().decode(bytes), field);
    }
    if (getExtension(input) !== '.svg') {
      return yield* Effect.fail(assetError(input, field, `"${input}" is not an .svg file`, 'svg_not_svg'));
    }
    const file = yield* readSource(input);
    return yield* validateSvg(new TextDecoder().decode(file.bytes), file.label);
  });

  const readImage = Effect.fnUntraced(function* (
    input: string,
    field: string,
  ): Effect.fn.Return<{ readonly src: string; readonly asset: LayerAsset }, AssetError | IoError> {
    const kind = getSourceKind(input);
    const isSvg =
      kind === 'svg' ||
      (kind === 'data' && getDataUrlMimeType(input) === 'image/svg+xml') ||
      (kind === 'path' && getExtension(input) === '.svg');
    if (isSvg) {
      const svg = yield* loadSvg(input, field);
      const { width, height } = svg.naturalSize;
      const sourceSvg = ensureSvgDimensions(svg.content);
      const prepared = yield* Effect.promise(() => prepareVector(sourceSvg));
      const vector =
        prepared.svg === sourceSvg
          ? undefined
          : { svg: yield* validateSvg(prepared.svg, field), padding: prepared.padding };
      return {
        src: kind === 'data' ? input : svg.content,
        asset: {
          kind: 'svg',
          svg,
          ...(vector && { vector }),
          defaultScale: getDefaultScale(width, height, UnknownSvgScale),
        },
      };
    }

    const { bytes, label } =
      kind === 'data'
        ? { bytes: yield* decodeData(input, field), label: field }
        : { ...(yield* readSource(input)), label: input };
    const raster = readRasterSize(bytes);
    if (!raster) {
      return yield* Effect.fail(
        assetError(label, field, `"${label}" is not an SVG, PNG or JPEG image`, 'unsupported_image'),
      );
    }
    return {
      src: `data:${raster.mimeType};base64,${encodeBase64(bytes)}`,
      asset: {
        kind: 'raster',
        ...raster,
        defaultScale: getDefaultScale(raster.width, raster.height, UnknownRasterScale),
      },
    };
  });

  const images = new Map<string, { readonly src: string; readonly asset: LayerAsset }>();
  const loadImage = Effect.fnUntraced(function* (input: string, field: string) {
    const cached = images.get(input);
    if (cached) {
      return cached;
    }
    const image = yield* readImage(input, field);
    images.set(input, image);
    return image;
  });
  const loadPlate = Effect.fnUntraced(function* (input: string, field: string) {
    const image = yield* loadImage(input, field);
    if (image.asset.kind === 'svg') {
      return { svg: image.asset.svg };
    }
    const raster = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><image width="1024" height="1024" preserveAspectRatio="xMidYMid slice" href="${image.src}"/></svg>`;
    const svg = yield* validateSvg(raster, field);
    return { svg, raster: { src: image.src, width: image.asset.width, height: image.asset.height } };
  });

  return { readSource, loadSvg, loadImage, loadPlate };
}
