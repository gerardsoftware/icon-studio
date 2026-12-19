// Writes Apple Icon Composer `.icon` bundles. Ported from Liquid Composer 2.1.0 (`src/engine/IconDocument.ts`
// export path and the layer defaults of `src/agent/api.ts` and `src/store/iconStore.ts`), MIT License,
// Copyright (c) 2026 Eddu (see THIRD_PARTY_NOTICES.md). https://github.com/frontedu/liquid-composer

import type { ImageEngine } from '#image-engine';
import { decodeDataUrl } from '#recipe/encoding';
import { selectTargetDesign, hasDarkDesign } from '#recipe/variants';
import type { LayerAsset, ResolvedRecipe } from '#recipe/resolve';
import { GlassEffectDefaults, getDataUrlMimeType, getSourceKind, listLayerEntries } from '#recipe/schema';
import type { BlendMode, FillSpec, GlassSpec, ImageLayerSpec, LayerSpec, TargetName } from '#recipe/schema';
import { getBackgroundGradient, rotatedVector, synthesizeBackgroundSvg, squircleVector } from '#recipe/svg';
import { planTarget, sharedGlassGroups } from '#recipe/target';
import type { TargetPlan } from '#recipe/target';
import { rasterizeImage } from './icon-renderer.ts';
import { gradientLine } from './gradient.ts';
import type { LinearGradient } from './gradient.ts';
import { loadSkia } from './skia.ts';
import { fillLinearGradient } from './skia-composite.ts';
import { createSurface, parseColor } from './pixel-buffer.ts';

/** Xcode needs version 27 for `.icon` files that use refractivity or specular location. */
export type XcodeCompatibility = 'xcode-26+' | 'xcode-27+';

export interface IconGradientFill {
  readonly 'linear-gradient': readonly [string, string];
  readonly orientation: {
    readonly start: { readonly x: number; readonly y: number };
    readonly stop: { readonly x: number; readonly y: number };
  };
}

export type IconFill = 'automatic' | { readonly solid: string } | IconGradientFill;

export interface IconPosition {
  readonly scale: number;
  readonly 'translation-in-points': readonly [number, number];
}

export interface IconLayerDocument {
  readonly 'blend-mode': BlendMode;
  readonly fill: IconFill;
  readonly glass: boolean;
  readonly hidden: boolean;
  readonly 'image-name'?: string;
  readonly name?: string;
  readonly opacity: number;
  readonly position: IconPosition;
}

export interface IconGlassDocument {
  readonly 'blur-material': number | null;
  readonly lighting: 'individual';
  readonly refractivity: {
    readonly depth: number;
    readonly enabled: boolean;
    readonly strength: number;
  };
  readonly shadow: {
    readonly kind: 'neutral' | 'none';
    readonly opacity: number;
  };
  readonly specular: boolean | 'inside' | 'outside';
  readonly translucency: {
    readonly enabled: boolean;
    readonly value: number;
  };
}

type DarkSpecializations<Value> = readonly [
  { readonly value: Value },
  { readonly appearance: 'dark'; readonly value: Value },
];

export interface IconGroupDocument extends IconGlassDocument {
  readonly 'blend-mode': BlendMode;
  readonly hidden?: boolean;
  readonly 'hidden-specializations'?: DarkSpecializations<boolean>;
  readonly layers: ReadonlyArray<IconLayerDocument>;
  readonly name?: string;
  readonly opacity: number;
  readonly position: IconPosition;
}

export interface IconDocumentJson {
  readonly features?: ReadonlyArray<string>;
  readonly fill?: IconFill;
  readonly 'fill-specializations'?: DarkSpecializations<IconFill>;
  readonly groups: ReadonlyArray<IconGroupDocument>;
  readonly 'supported-platforms': {
    readonly circles: readonly ['watchOS'];
    readonly squares: 'shared';
  };
}

export interface AppleIconBundle {
  /** The bundle directory name, such as `MyApp.icon`. */
  readonly name: string;
  /** Bundle files keyed by path inside the bundle, such as `icon.json` and `Assets/Glyph.svg`. */
  readonly files: Readonly<Record<string, Uint8Array>>;
  readonly iconJson: IconDocumentJson;
  /** The `icon.json` feature flags, such as `refractivity`. */
  readonly features: ReadonlyArray<string>;
  readonly xcodeCompatibility: XcodeCompatibility;
  readonly warnings: ReadonlyArray<string>;
}

/** Icon Composer lays out layers on a 1024-point canvas. */
const CanvasPoints = 1024;
const IconBlendModes = new Set<BlendMode>([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'soft-light',
  'hard-light',
  'plus-lighter',
]);
const IdentityPosition: IconPosition = { scale: 1, 'translation-in-points': [0, 0] };
const RefractionHeightMin = 12.8;
const RefractionHeightRange = 243.2;
const ImageExtensions = new Map([
  ['image/svg+xml', 'svg'],
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
]);
/** Liquid Composer's layout scale when an image has no readable size. */
const UnknownScale = { svg: 80, raster: 100 } as const;
const LayerDefaults = { translucency: 50, blur: 50, shadow: 50 } as const;
const Decimals = 5;

interface IconAsset {
  readonly file: string;
  /** The factor that fits the image inside the 1024-point canvas. */
  readonly fit: number;
}

/**
 * Builds `<Name>.icon/icon.json` and `<Name>.icon/Assets/*` from a resolved recipe, as Liquid Composer's
 * Export .icon does. When `target` is given, its layer overrides, scaling, material intensity, and background
 * plate are applied. Use a renderer session for rotated PNG and JPEG inputs.
 */
export function exportAppleIconBundle(resolved: ResolvedRecipe, target?: TargetName): AppleIconBundle {
  const source = selectTargetDesign(resolved, target);
  const primary = exportAppleDesign(source, applePlan(source, target));
  if (!hasDarkDesign(resolved, target)) {
    return primary;
  }
  const dark = selectTargetDesign(resolved, target, 'dark');
  return combineDesigns(primary, exportAppleDesign(dark, applePlan(dark, target)));
}

// Keep the transformed asset centered and pad enough to avoid clipping the rotated corners.
function rotatedSize(rotation: number) {
  const angle = (rotation * Math.PI) / 180;
  return rotation % 90 === 0
    ? CanvasPoints
    : Math.ceil(CanvasPoints * (Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle))));
}

/** Bake transformations unsupported by Apple's position and fill fields into individual bitmap assets. */
export async function renderAppleIconBundle(engine: ImageEngine, resolved: ResolvedRecipe, target?: TargetName) {
  async function renderDesign(design: ResolvedRecipe) {
    const plan = applePlan(design, target);
    const bitmaps = new Map<ImageLayerSpec, Uint8Array>();
    for (const { layer, path } of listLayerEntries({ layers: plan.layers })) {
      const asset = design.layerAssets[path];
      if (layer.type === 'group' || !layer.src || asset?.kind !== 'raster') {
        continue;
      }
      const rotation = (layer.layout?.rotation ?? 0) % 360;
      const paint = layer.fill?.type === 'gradient' && !gradientToIcon(layer.fill) ? layer.fill : undefined;
      if (rotation || paint) {
        const size = rotatedSize(rotation);
        const center = size / 2;
        const fit = getCanvasFit(asset);
        const width = asset.width * fit;
        const height = asset.height * fit;
        const pixels = await rasterizeImage(
          engine,
          layer.src,
          size,
          size,
          {
            x: center - width / 2,
            y: center - height / 2,
            width,
            height,
          },
          rotation,
        );
        if (paint) {
          await loadSkia();
          const gradient = createSurface(size);
          const edge = (size - CanvasPoints) / 2;
          fillLinearGradient(gradient, paint, { x: edge, y: edge, width: CanvasPoints, height: CanvasPoints });
          // The gradient is premultiplied. Store straight RGB and mask its alpha with the original image.
          for (let i = 0; i < pixels.data.length; i += 4) {
            const alpha = gradient.data[i + 3] ?? 0;
            const scale = alpha > 0 ? 255 / alpha : 0;
            pixels.data[i] = (gradient.data[i] ?? 0) * scale;
            pixels.data[i + 1] = (gradient.data[i + 1] ?? 0) * scale;
            pixels.data[i + 2] = (gradient.data[i + 2] ?? 0) * scale;
            pixels.data[i + 3] = (pixels.data[i + 3] ?? 0) * alpha;
          }
        }
        bitmaps.set(layer, await engine.encodeRender(pixels, size));
      }
    }
    return exportAppleDesign(design, plan, bitmaps);
  }
  const primary = await renderDesign(selectTargetDesign(resolved, target));
  return hasDarkDesign(resolved, target)
    ? combineDesigns(primary, await renderDesign(selectTargetDesign(resolved, target, 'dark')))
    : primary;
}

function combineDesigns(primary: AppleIconBundle, dark: AppleIconBundle): AppleIconBundle {
  const files = { ...primary.files };
  const renamed = new Map<string, string>();
  for (const [path, bytes] of Object.entries(dark.files)) {
    if (path === 'icon.json') {
      continue;
    }
    const original = path.slice('Assets/'.length);
    let name = `Dark ${original}`;
    for (let count = 2; Object.hasOwn(files, `Assets/${name}`); count++) {
      name = `Dark ${count} ${original}`;
    }
    files[`Assets/${name}`] = bytes;
    renamed.set(original, name);
  }

  const groups = [
    ...primary.iconJson.groups.map((group) => specializeGroupVisibility(group, 'default')),
    ...dark.iconJson.groups.map((group) => {
      const layers = group.layers.map((layer) => {
        const name = layer['image-name'];
        const replacement = name === undefined ? undefined : renamed.get(name);
        return replacement === undefined ? layer : { ...layer, 'image-name': replacement };
      });
      return specializeGroupVisibility({ ...group, layers }, 'dark');
    }),
  ];
  const features = [...new Set([...primary.features, ...dark.features])];
  const iconJson: IconDocumentJson = {
    ...(features.length > 0 && { features }),
    'fill-specializations': [
      { value: primary.iconJson.fill ?? 'automatic' },
      { appearance: 'dark', value: dark.iconJson.fill ?? 'automatic' },
    ],
    groups,
    'supported-platforms': primary.iconJson['supported-platforms'],
  };
  files['icon.json'] = new TextEncoder().encode(formatIconJson(iconJson));
  return {
    ...primary,
    files,
    iconJson,
    features,
    xcodeCompatibility: features.length > 0 ? 'xcode-27+' : 'xcode-26+',
    warnings: [...new Set([...primary.warnings, ...dark.warnings])],
  };
}

function specializeGroupVisibility(group: IconGroupDocument, design: 'default' | 'dark'): IconGroupDocument {
  const { hidden = false, ...rest } = group;
  return {
    ...rest,
    'hidden-specializations': [
      { value: design === 'dark' || hidden },
      { appearance: 'dark', value: design === 'default' || hidden },
    ],
  };
}

export function applePlan(resolved: ResolvedRecipe, target?: TargetName) {
  return planTarget(resolved, target, {
    appearance: resolved.dark || resolved.config.androidThemed !== undefined ? 'default' : undefined,
    // Apple supplies its own automatic fill only if the recipe has no fallback plate.
    requirePlate: Boolean(resolved.recipe.background || resolved.assets.background),
  });
}

function exportAppleDesign(
  resolved: ResolvedRecipe,
  plan: TargetPlan,
  bitmaps?: ReadonlyMap<ImageLayerSpec, Uint8Array>,
): AppleIconBundle {
  const { recipe } = resolved;
  const files: Record<string, Uint8Array> = {};
  const warnings = new Set(plan.warnings);
  const names = getLayerNames(plan.layers);
  const takenFiles = new Set<string>();

  const allocateFile = (baseName: string, extension: string, bytes: Uint8Array) => {
    const sourceFile = safeName(`${baseName}.${extension}`);
    const dot = sourceFile.lastIndexOf('.');
    const stem = dot > 0 ? sourceFile.slice(0, dot) : sourceFile;
    const ext = dot > 0 ? sourceFile.slice(dot) : `.${extension}`;
    let file = `${stem}${ext}`;
    for (let index = 2; takenFiles.has(file); index++) {
      file = `${stem} ${index}${ext}`;
    }
    takenFiles.add(file);
    files[`Assets/${file}`] = bytes;
    return file;
  };

  const addAsset = (layer: ImageLayerSpec, path: string): IconAsset => {
    const name = names.get(layer) ?? 'Layer';
    const asset = resolved.layerAssets[path];
    const rotation = (layer.layout?.rotation ?? 0) % 360;
    const paint = layer.fill?.type === 'gradient' && !gradientToIcon(layer.fill) ? layer.fill : undefined;
    if (layer.src === undefined) {
      const bytes = new TextEncoder().encode(squircleVector(rotation, rotatedSize(rotation), paint));
      return { file: allocateFile(name, 'svg', bytes), fit: 1 };
    }
    if (asset && (rotation || paint || (asset.kind === 'svg' && asset.vector))) {
      if (asset.kind === 'svg') {
        const size = Math.ceil(rotatedSize(rotation) * (1 + 2 * (asset.vector?.padding ?? 0)));
        const bytes = new TextEncoder().encode(rotatedVector(asset.svg, rotation, size, paint, asset.vector));
        return { file: allocateFile(name, 'svg', bytes), fit: 1 };
      }
      const bytes = bitmaps?.get(layer);
      if (!bytes) {
        throw new Error(`Use a renderer session to transform raster artwork in "${name}" for Apple export.`);
      }
      return { file: allocateFile(name, 'png', bytes), fit: 1 };
    }
    const image = decodeImage(layer.src);
    const file = allocateFile(name, image.extension, image.bytes);
    return { file, fit: getFit(asset) };
  };

  const layerToIcon = (layer: ImageLayerSpec, path: string, isWrapped: boolean): IconLayerDocument => {
    const asset = addAsset(layer, path);
    const scale = layer.layout?.scale ?? resolved.layerAssets[path]?.defaultScale ?? UnknownScale.svg;
    const layerName = names.get(layer);
    return {
      'blend-mode': isWrapped ? 'normal' : blendToIcon(layer.blendMode, warnings),
      fill: fillToIcon(layer.fill ?? { type: 'none' }),
      glass: layer.liquidGlass?.enabled ?? true,
      hidden: isWrapped ? false : layer.visible === false,
      'image-name': asset.file,
      ...(layerName !== undefined && { name: layerName }),
      opacity: isWrapped ? 1 : round((layer.opacity ?? 100) / 100),
      position: {
        scale: round((scale / 100) * asset.fit),
        'translation-in-points': [
          round(((layer.layout?.x ?? 0) / 100) * CanvasPoints),
          round(((layer.layout?.y ?? 0) / 100) * CanvasPoints),
        ],
      },
    };
  };

  const shared = sharedGlassGroups(resolved, plan);
  let nextIndex = 0;
  const foregroundGroups = plan.layers.flatMap((layer, index): ReadonlyArray<IconGroupDocument> => {
    if (index < nextIndex) {
      return [];
    }
    const folder = shared.get(index);
    if (folder) {
      nextIndex = index + folder.members.length;
      return [
        {
          ...glassToIcon(folder.first.liquidGlass),
          name: folder.name,
          'blend-mode': 'normal',
          hidden: false,
          opacity: 1,
          position: IdentityPosition,
          layers: folder.members.map((child, i) => layerToIcon(child, 'layers.' + (index + i), false)),
        },
      ];
    }
    const path = `layers.${index}`;
    if (layer.type !== 'group') {
      if (!layer.src && (!layer.fill || layer.fill.type === 'none')) {
        warnings.add('layers without an image were skipped');
        return [];
      }
      return [
        {
          ...glassToIcon(layer.liquidGlass),
          'blend-mode': blendToIcon(layer.blendMode, warnings),
          hidden: layer.visible === false,
          layers: [layerToIcon(layer, path, true)],
          opacity: round((layer.opacity ?? 100) / 100),
          position: IdentityPosition,
        },
      ];
    }
    const children = (layer.layers ?? []).map((child, childIndex) => ({
      child,
      path: `${path}.layers.${childIndex}`,
    }));
    const members = children.filter(
      ({ child }) => child.src !== undefined || (child.fill && child.fill.type !== 'none'),
    );
    if (members.length < children.length) {
      warnings.add('layers without an image were skipped');
    }
    const [first] = members;
    if (first === undefined) {
      return [];
    }
    const source = members.find(({ child }) => child.liquidGlass?.enabled ?? true) ?? first;
    const groupName = names.get(layer);
    return [
      {
        ...glassToIcon(source.child.liquidGlass),
        'blend-mode': blendToIcon(layer.blendMode, warnings),
        hidden: layer.visible === false,
        layers: members.map(({ child, path: childPath }) => layerToIcon(child, childPath, false)),
        ...(groupName !== undefined && { name: groupName }),
        opacity: round((layer.opacity ?? 100) / 100),
        position: IdentityPosition,
      },
    ];
  });

  const backgroundFill = gradientToIcon(getBackgroundGradient(plan.background));
  const plateGroups = (() => {
    if (plan.plate.kind === 'synthesized' && !backgroundFill) {
      const svg = synthesizeBackgroundSvg(plan.background, 'default');
      const file = allocateFile('Background', 'svg', new TextEncoder().encode(svg));
      return [createPlateGroup(file, 1)];
    }
    if (plan.plate.kind !== 'svg') {
      return [];
    }
    const { background, backgroundRaster } = resolved.assets;
    if (plan.plate.svg === background && backgroundRaster) {
      const image = decodeImage(backgroundRaster.src);
      const file = allocateFile('Background', image.extension, image.bytes);
      const scale = CanvasPoints / Math.min(backgroundRaster.width, backgroundRaster.height);
      return [createPlateGroup(file, scale)];
    }
    const file = allocateFile('Background', 'svg', new TextEncoder().encode(plan.plate.svg.content));
    return [createPlateGroup(file, getCanvasFit(plan.plate.svg.naturalSize))];
  })();
  const groups = [...foregroundGroups, ...plateGroups];

  if (plan.plate.kind === 'none') {
    warnings.add(
      'background "transparent" cannot be represented in an Apple .icon bundle; exported with automatic fill',
    );
  }
  if (plan.appearance !== 'default') {
    warnings.add(
      `appearance "${plan.appearance}" is not baked into native .icon bundles; iOS and macOS derive dark and clear appearances automatically`,
    );
  }

  const features = [
    ...(groups.some((group) => group.refractivity.enabled) ? ['refractivity'] : []),
    ...(groups.some((group) => typeof group.specular === 'string') ? ['specular-location'] : []),
  ];
  const iconJson: IconDocumentJson = {
    ...(features.length > 0 && { features }),
    fill: plan.plate.kind === 'none' ? 'automatic' : (backgroundFill ?? 'automatic'),
    groups,
    'supported-platforms': { circles: ['watchOS'], squares: 'shared' },
  };
  files['icon.json'] = new TextEncoder().encode(formatIconJson(iconJson));

  return {
    name: `${safeName(recipe.name ?? 'Untitled')}.icon`,
    files,
    iconJson,
    features,
    xcodeCompatibility: features.length > 0 ? 'xcode-27+' : 'xcode-26+',
    warnings: [...warnings].map((warning) => `Export .icon: ${warning}`),
  };
}

/** Icon Composer's layout: two-space JSON with sorted keys and a space before each colon. */
function formatIconJson(iconJson: IconDocumentJson): string {
  return formatJsonValue(iconJson, 0);
}

function formatJsonValue(value: unknown, depth: number): string {
  if (typeof value !== 'object' || value === null) {
    return JSON.stringify(value);
  }
  const pad = '  '.repeat(depth);
  const childPad = '  '.repeat(depth + 1);
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return '[]';
    }
    return `[\n${value.map((item) => `${childPad}${formatJsonValue(item, depth + 1)}`).join(',\n')}\n${pad}]`;
  }
  const entries = Object.entries(value)
    .filter((entry) => entry[1] !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) {
    return '{}';
  }
  const lines = entries.map(([key, item]) => `${childPad}${JSON.stringify(key)} : ${formatJsonValue(item, depth + 1)}`);
  return `{\n${lines.join(',\n')}\n${pad}}`;
}

/**
 * Liquid Composer's layer names: given names stay, and unnamed layers and groups become `Layer n` or
 * `Group n` with one counter, skipping taken names.
 */
function getLayerNames(layers: ReadonlyArray<LayerSpec>) {
  const entries = layers.flatMap((layer): ReadonlyArray<LayerSpec> => [
    layer,
    ...(layer.type === 'group' ? (layer.layers ?? []) : []),
  ]);
  const taken = new Set(entries.flatMap((layer) => (layer.name ? [layer.name] : [])));
  const names = new Map<LayerSpec, string>();
  let counter = 0;
  for (const layer of entries) {
    let name = layer.name;
    while (!name || (!layer.name && taken.has(name))) {
      counter++;
      name = `${layer.type === 'group' ? 'Group' : 'Layer'} ${counter}`;
    }
    taken.add(name);
    names.set(layer, name);
  }
  return names;
}

/** Reads inline SVG markup or a data URL, as the resolver writes them, keeping the original bytes. */
function decodeImage(src: string) {
  if (getSourceKind(src) !== 'data') {
    return { bytes: new TextEncoder().encode(src), extension: 'svg' };
  }
  return {
    bytes: decodeDataUrl(src),
    extension: ImageExtensions.get(getDataUrlMimeType(src)) ?? 'png',
  };
}

/** The SVG plate as an unglazed group under the foreground, contain-fit to the canvas. */
function createPlateGroup(file: string, scale: number): IconGroupDocument {
  return {
    ...glassToIcon({ enabled: false, shadow: { enabled: false }, translucency: { enabled: false } }),
    'blend-mode': 'normal',
    hidden: false,
    layers: [
      {
        'blend-mode': 'normal',
        fill: 'automatic',
        glass: false,
        hidden: false,
        'image-name': file,
        name: 'Background',
        opacity: 1,
        position: { scale: round(scale), 'translation-in-points': [0, 0] },
      },
    ],
    opacity: 1,
    position: IdentityPosition,
  };
}

function getFit(asset: LayerAsset | undefined) {
  return getCanvasFit(asset?.kind === 'svg' ? asset.svg.naturalSize : asset);
}

/** The factor that contain-fits an image of `size` into the canvas, or 1 when its size is unknown. */
function getCanvasFit(size: { readonly width: number; readonly height: number } | undefined) {
  if (!size || !(size.width > 0 && size.height > 0)) {
    return 1;
  }
  return Math.min(CanvasPoints / size.width, CanvasPoints / size.height);
}

function fillToIcon(fill: FillSpec): IconFill {
  if (fill.type === 'solid') {
    return { solid: toIconColor(fill.color) };
  }
  if (fill.type === 'gradient') {
    return gradientToIcon(fill) ?? 'automatic';
  }
  return 'automatic';
}

/** The native field has two colors. Keep additional or coincident stops in the asset itself. */
function gradientToIcon(gradient: LinearGradient): IconGradientFill | undefined {
  const [a, b] = gradient.stops.toSorted((left, right) => left.offset - right.offset);
  if (!a || !b || gradient.stops.length !== 2 || a.offset === b.offset) {
    return undefined;
  }
  const { start, stop } = gradientLine(gradient.angle);
  const point = (offset: number) => ({
    x: round(start.x + (stop.x - start.x) * offset),
    y: round(start.y + (stop.y - start.y) * offset),
  });
  return {
    'linear-gradient': [toIconColor(a.color), toIconColor(b.color)],
    orientation: { start: point(a.offset), stop: point(b.offset) },
  };
}

function toIconColor(css: string) {
  return `srgb:${parseColor(css)
    .map((channel) => Math.min(1, Math.max(0, channel)).toFixed(Decimals))
    .join(',')}`;
}

function blendToIcon(mode: BlendMode | undefined, warnings: Set<string>): BlendMode {
  const blend = mode ?? 'normal';
  if (IconBlendModes.has(blend)) {
    return blend;
  }
  warnings.add(`blend mode "${blend}" has no Icon Composer equivalent, exported as normal`);
  return 'normal';
}

/** The group glass keys of `icon.json`, from a layer's glass with Liquid Composer's defaults applied. */
function glassToIcon(glass: GlassSpec | undefined): IconGlassDocument {
  const effects = { ...GlassEffectDefaults, ...glass?.effects };
  const blur = glass?.blur?.enabled ?? false;
  return {
    'blur-material': blur ? round((glass?.blur?.value ?? LayerDefaults.blur) / 100) : null,
    lighting: 'individual',
    refractivity: {
      depth: round(clamp(((effects.bevel / 100) * CanvasPoints - RefractionHeightMin) / RefractionHeightRange, 0, 1)),
      enabled: glass?.refraction?.enabled ?? false,
      strength: round(clamp(effects.refraction / 100, -1, 1)),
    },
    shadow: {
      kind: (glass?.shadow?.enabled ?? true) ? 'neutral' : 'none',
      opacity: round((glass?.shadow?.value ?? LayerDefaults.shadow) / 100),
    },
    specular: glass?.specular ?? true,
    translucency: {
      enabled: glass?.translucency?.enabled ?? true,
      value: round((glass?.translucency?.value ?? LayerDefaults.translucency) / 100),
    },
  };
}

/** Replaces characters that file systems reject. */
function safeName(name: string) {
  return name.replaceAll(/[\\/:*?"<>|]/g, '-').trim() || 'Untitled';
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function round(value: number) {
  return Number(value.toFixed(Decimals));
}
