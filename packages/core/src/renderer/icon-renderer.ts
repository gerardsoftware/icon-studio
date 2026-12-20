// Renders a native recipe with OpenPencil and Skia. Ported from Liquid Composer 2.1.0 (`src/engine/IconRenderer.ts` and the
// layer defaults of `src/agent/api.ts` and `src/store/iconStore.ts`), MIT License, Copyright (c) 2026 Eddu
// (see THIRD_PARTY_NOTICES.md). The same material passes run in Node, browsers and workers.

import { shadowRing } from './filter-kernels.ts';
import type { ImageEngine, Rasterizer } from '#image-engine';
import { decodeDataUrl, encodeBase64 } from '#recipe/encoding';
import { prepareVector } from '#renderer/open-pencil';
import type { AppearanceMode, BlendMode, FillSpec, LayerSpec, NativeRecipe } from '#recipe/schema';
import { ensureSvgDimensions, getBackgroundGradient, getSquirclePath } from '#recipe/svg';
import {
  ChicletClearHighlights,
  ChicletHighlights,
  ChicletLightLongitude,
  ChicletMinBrightLuma,
  ClearMode,
  LayerShadow,
  resolveGlass,
  Material,
  MitigatedChiclet,
  SystemDarkGradient,
} from './glass-contract.ts';
import type { GlassState, ChicletHighlight, DarklightPlacement, LiquidGlassParams, Vcm } from './glass-contract.ts';
import { verticalGradient } from './gradient.ts';
import type { LinearGradient } from './gradient.ts';
import { loadSkia, getSkia } from './skia.ts';
import { composite, fillLinearGradient, fillSolid } from './skia-composite.ts';
import { releaseLayerField, renderLiquidGlassWithBounds } from './liquid-glass.ts';
import {
  blurPlanes,
  buildSignedDistances,
  clamp01,
  cloneSurface,
  createSurface,
  findSurfaceInk,
  getHslLightness,
  getLuma,
  parseColor,
  placeAlphaFromSurface,
  placeAlphaToSurface,
  placeSurface,
  surfaceFromPixels,
  surfaceToPixels,
} from './pixel-buffer.ts';
import type { PixelBuffer, PixelRect, Placement, Surface } from './pixel-buffer.ts';
import type { IconRenderer, IconRenderOptions } from './renderer.ts';

/** Liquid Composer release whose material and recipe contract this renderer implements. */
export const LiquidGlassSpecVersion = '2.1.0';

export const LiquidGlassRenderer: IconRenderer = {
  info: { renderer: 'open-pencil-skia', liquidGlassSpec: LiquidGlassSpecVersion, mode: 'cpu' },
  renderPng: renderIconPng,
  createPreview: (engine) => createPreviewSession(engine, (surface) => surfaceToStraightRgba(surface.data), true),
};

/** Icons render at least this large and are then downscaled, so small sizes keep the full-size detail. */
export const MinRenderSize = 1024;

/** Liquid Composer lays out layers on a 1024-point canvas. */
const CanvasPoints = 1024;
const LightAngle = 90;
const LayerDefaults = { svgScale: 80, rasterScale: 100 } as const;
const MaxScale = 400;
const ScalePrecision = 1000;
/** HSL lightness at or above which art or a fill takes the light background in Dark. */
const DarkAdaptLight = 0.85;
/** HSL lightness of the light background below which Dark adapts nothing. */
const DarkAdaptBackgroundMin = 0.2;
/** Alpha above which a probe pixel counts, out of 255. */
const ProbeMinAlpha = 60;
const LightArtProbeSize = 64;
const BackgroundProbeSize = 16;
const ClearMaskBackground = '#00ff00';
const ShadowWorkSize = 512;
const ShadowRingSteps = 24;
const ShadowRingScales = [1, 0.75, 0.5, 0.25] as const;
const FeatherSigma = 1.2;
const ChicletMargin = 2;
const SrgbLinearLimit = 3.1308e-3;

// ── Layers ──

interface LoadedImage {
  readonly kind: 'svg' | 'raster';
  /** A base64 data URL of the image to draw: for SVG, the prepared vector with its overflow padding. */
  readonly href: string;
  /** Natural size of the original artwork in CSS pixels, or 0 when unknown. Layout fits this size. */
  readonly width: number;
  readonly height: number;
  /** Space `href` adds on each edge for overflowing paint, as a fraction of the natural width and height. */
  readonly padding: number;
}

interface ImageLayer {
  readonly kind: 'layer';
  readonly visible: boolean;
  readonly opacity: number;
  readonly blendMode: BlendMode;
  readonly image: LoadedImage | undefined;
  readonly layout: { readonly x: number; readonly y: number; readonly scale: number; readonly rotation: number };
  readonly fill: FillSpec;
  readonly glass: GlassState;
}

interface GroupLayer {
  readonly kind: 'group';
  readonly visible: boolean;
  readonly opacity: number;
  readonly blendMode: BlendMode;
  /** Children in paint order, bottom first. */
  readonly children: ReadonlyArray<ImageLayer>;
}

type SceneLayer = ImageLayer | GroupLayer;

/**
 * Loads every layer image and applies Liquid Composer's defaults. Recipes list layers top first; the result is
 * in paint order, bottom first, like Liquid Composer's ascending layer `order`.
 */
async function loadLayers(specs: ReadonlyArray<LayerSpec>, rasterizer: Rasterizer): Promise<ReadonlyArray<SceneLayer>> {
  const images = new Map<string, Promise<LoadedImage>>();
  const load = (src: string) => {
    const known = images.get(src);
    if (known) {
      return known;
    }
    const loaded = loadImage(src, rasterizer);
    images.set(src, loaded);
    return loaded;
  };
  const toImageLayer = async (spec: Extract<LayerSpec, { readonly src?: string }>): Promise<ImageLayer> => {
    const image = spec.src === undefined ? undefined : await load(spec.src);
    const fallbackScale = image?.kind === 'raster' ? LayerDefaults.rasterScale : LayerDefaults.svgScale;
    return {
      kind: 'layer',
      visible: spec.visible ?? true,
      opacity: spec.opacity ?? 100,
      blendMode: spec.blendMode ?? 'normal',
      image,
      layout: {
        x: spec.layout?.x ?? 0,
        y: spec.layout?.y ?? 0,
        scale: spec.layout?.scale ?? getNaturalScale(image, fallbackScale),
        rotation: (spec.layout?.rotation ?? 0) % 360,
      },
      fill: spec.fill ?? { type: 'none' },
      glass: resolveGlass(spec.liquidGlass),
    };
  };
  const layers = await Promise.all(
    specs.map(async (spec): Promise<SceneLayer> => {
      if (spec.type === 'group') {
        const children = await Promise.all((spec.layers ?? []).map(toImageLayer));
        return {
          kind: 'group',
          visible: spec.visible ?? true,
          opacity: spec.opacity ?? 100,
          blendMode: spec.blendMode ?? 'normal',
          children: children.toReversed(),
        };
      }
      return toImageLayer(spec);
    }),
  );
  return layers.toReversed();
}

/** Liquid Composer's `naturalScale`: the longer side relative to the 1024-point canvas. */
function getNaturalScale(image: LoadedImage | undefined, fallback: number) {
  if (!image || !(image.width > 0 && image.height > 0)) {
    return fallback;
  }
  const scale =
    Math.round((Math.max(image.width, image.height) / CanvasPoints) * 100 * ScalePrecision) / ScalePrecision;
  return Math.min(MaxScale, Math.max(1, scale));
}

const DataUrlMimeType = /^data:([^;,]+)/;

/**
 * Reads a layer `src`: inline SVG markup or a data URL, as the resolver writes them. SVG layers are measured as
 * authored and drawn from their prepared vector, which keeps paint that overflows the viewport.
 */
async function loadImage(src: string, rasterizer: Rasterizer): Promise<LoadedImage> {
  const isDataUrl = src.startsWith('data:');
  const mimeType = isDataUrl ? (DataUrlMimeType.exec(src)?.[1] ?? '').toLowerCase() : 'image/svg+xml';
  const rawBytes = isDataUrl ? decodeDataUrl(src) : new TextEncoder().encode(src);
  if (mimeType !== 'image/svg+xml') {
    const { width, height } = await rasterizer.measureImage(rawBytes, mimeType);
    return { kind: 'raster', href: `data:${mimeType};base64,${encodeBase64(rawBytes)}`, width, height, padding: 0 };
  }
  const svg = ensureSvgDimensions(new TextDecoder().decode(rawBytes));
  const [{ width, height }, vector] = await Promise.all([
    rasterizer.measureImage(new TextEncoder().encode(svg), mimeType),
    prepareVector(svg),
  ]);
  return {
    kind: 'svg',
    href: `data:${mimeType};base64,${encodeBase64(new TextEncoder().encode(vector.svg))}`,
    width,
    height,
    padding: vector.padding,
  };
}

/** `frame` grown by the image's padding on each edge: where its prepared artwork draws. */
function padFrame(frame: Placement, padding: number): Placement {
  if (!padding) {
    return frame;
  }
  const padX = frame.width * padding;
  const padY = frame.height * padding;
  return {
    x: frame.x - padX,
    y: frame.y - padY,
    width: frame.width + 2 * padX,
    height: frame.height + 2 * padY,
  };
}

// ── Rasterizing ──

function openSvg(width: number, height: number) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`;
}

/** Draws `image` stretched to `placement` on a transparent `width` × `height` canvas. */
export function rasterizeImage(
  rasterizer: Rasterizer,
  href: string,
  width: number,
  height: number,
  placement: Placement,
  rotation = 0,
) {
  const transform = rotation
    ? ` transform="rotate(${rotation} ${placement.x + placement.width / 2} ${placement.y + placement.height / 2})"`
    : '';
  return rasterizer.rasterizeSvg(
    `${openSvg(width, height)}<image x="${placement.x}" y="${placement.y}" width="${placement.width}" ` +
      `height="${placement.height}" preserveAspectRatio="none" href="${href}"${transform}/></svg>`,
    width,
    height,
  );
}

/** The squircle plate outline, filled white, under `transform`. */
function rasterizeSquircle(rasterizer: Rasterizer, size: number, transform = '') {
  const attribute = transform ? ` transform="${transform}"` : '';
  return rasterizer.rasterizeSvg(
    `${openSvg(size, size)}<path d="${getSquirclePath(size)}" fill="#fff"${attribute}/></svg>`,
    size,
    size,
  );
}

const MaxEnclosureCacheEntries = 5;

function rememberEnclosure<Key, Value>(
  cache: Map<Key, Value>,
  key: Key,
  value: Value,
  limit: number = MaxEnclosureCacheEntries,
) {
  cache.set(key, value);
  if (cache.size > limit) {
    const oldest = cache.keys().next();
    if (!oldest.done) {
      cache.delete(oldest.value);
    }
  }
}

const SquircleMasks = new WeakMap<Rasterizer, Map<number, Promise<Float32Array>>>();

/** Squircle coverage from 0 to 1, cached per rasterizer and size. */
function getSquircleMask(rasterizer: Rasterizer, size: number) {
  const masks = SquircleMasks.get(rasterizer) ?? new Map<number, Promise<Float32Array>>();
  SquircleMasks.set(rasterizer, masks);
  const known = masks.get(size);
  if (known) {
    return known;
  }
  const mask = rasterizeSquircle(rasterizer, size).then((pixels) => {
    const coverage = new Float32Array(size * size);
    for (let index = 0; index < coverage.length; index++) {
      coverage[index] = (pixels.data[index * 4 + 3] ?? 0) / 255;
    }
    return coverage;
  });
  rememberEnclosure(masks, size, mask);
  return mask;
}

// ── Content ──

interface LayerContent {
  readonly sharedBase?: boolean;
  readonly surface: Surface;
  /** Paint alpha is separate from the artwork's silhouette for glass edge detection. */
  readonly paintAlpha?: number | Float32Array | undefined;
  /** The placed art, in render pixels. */
  readonly frame: Placement;
}

function contentBytes({ surface, paintAlpha }: LayerContent) {
  return surface.data.byteLength + (typeof paintAlpha === 'object' ? paintAlpha.byteLength : 0);
}

// Two full 896px glass layers on a 2× display can use 98 MiB. Allocate
// only for the current working set and discard it on zoom or resize.
const MaxPreviewContentBytes = 100 * 1024 * 1024;
// Artwork, shading, shadow and a full-size distance field. Above 1280px
// a single glass layer exceeds the budget, so byte previews reuse planes in place.
const GlassBytesPerPixel = 4 * 4 * Float32Array.BYTES_PER_ELEMENT;

// Keep one unfinished composite per preview or export engine.
const MaxPreviewPrefixBytes = 128 * 1024 * 1024;

interface PreviewPrefix {
  readonly index: number;
  readonly surface: Surface;
  readonly iconBright: boolean;
  readonly feed: symbol;
}

interface PreviewComposition {
  readonly scene: string;
  readonly layers: ReadonlyArray<string>;
  readonly prefix: PreviewPrefix | undefined;
}

const ExportPrefixes = new WeakMap<ImageEngine, PreviewPrefixCache>();

class PreviewPrefixCache {
  #previous: PreviewComposition | undefined;
  // A bare export can follow its rounded counterpart after other target sizes.
  // Store only the finished square pixels, never another floating-point drawing.
  plate?: { key: string; opaque: boolean; implicit: boolean };
  unmasked?: { key: string; pixels: PixelBuffer };

  plan(scene: string, layers: ReadonlyArray<SceneLayer>, size: number, hasSeparateBackground: boolean) {
    const bytes = size * size * 4 * Float32Array.BYTES_PER_ELEMENT;
    if (hasSeparateBackground || !layers.length || bytes > MaxPreviewPrefixBytes) {
      this.#previous = undefined;
      return;
    }

    const keys = layers.map((layer) => JSON.stringify(layer));
    const previous = this.#previous?.scene === scene ? this.#previous : undefined;
    let shared = 0;
    while (previous && shared < keys.length && keys[shared] === previous.layers[shared]) {
      shared++;
    }
    // If the bottom layer changed, start a new stack for subsequent edits.
    const captureAt = shared ? Math.min(shared, keys.length - 1) : keys.length - 1;
    const reusable = previous?.prefix && previous.prefix.index <= shared ? previous.prefix : undefined;
    return { scene, keys, reusable, captureAt };
  }

  // A frame reads the old prefix synchronously, before the next await.
  // Lease its storage to just this frame when replacing the prefix.
  takeSurface(size: number) {
    const surface = this.#previous?.prefix?.surface;
    this.#previous = undefined;
    return surface?.width === size ? surface : undefined;
  }

  commit(frame: PreviewComposition) {
    this.#previous = frame;
  }
}

type ShadowGeometry = Pick<RenderedShadow, 'surface' | 'rect'>;

type GlassFeed = string | symbol | CompositedFeed;

interface CachedLayerRender {
  readonly feed: GlassFeed | undefined;
  readonly material: string;
  readonly rendered: RenderedLayer;
}

interface CompositedFeed {
  readonly input: GlassFeed;
  readonly blendMode: BlendMode;
  readonly opacity: number;
  readonly shadowAlpha: number;
}

class PreviewLayerCache {
  active = false;
  readonly prefix = new PreviewPrefixCache();
  readonly shadows = new WeakMap<LayerContent, ShadowGeometry>();
  readonly renders = new WeakMap<LayerContent, CachedLayerRender>();
  readonly compact: boolean;
  constructor(compact = false) {
    this.compact = compact;
  }
  workspace?: WeakRef<RenderWorkspace>;
  readonly #detached = new Map<'shade' | 'shadow' | 'layer', WeakRef<Surface>>();

  takeOutput(kind: 'shade' | 'shadow' | 'layer', size: number) {
    const plane = this.#detached.get(kind)?.deref();
    this.#detached.delete(kind);
    if (plane?.width === size) {
      plane.data.fill(0);
      // Distance fields are keyed by surface identity. Reuse the underlying
      // bytes, but let the previous artwork and its field be collected.
      return { ...plane };
    }
  }

  readonly #feeds = new WeakMap<RenderedLayer, CompositedFeed>();
  readonly #contents = new Map<string, { content: LayerContent; bytes: number }>();
  #bytes = 0;

  get(key: string) {
    const content = this.#contents.get(key);
    if (content) {
      this.#contents.delete(key);
      this.#contents.set(key, content);
    }
    return content?.content;
  }

  set(key: string, content: LayerContent, glass: GlassState, colorMode: boolean) {
    // Flat Clear layers retain a separate encoded mask. Glass layers keep
    // their shading, distance field and, when enabled, a shadow.
    const extra = glass.enabled ? 2 + Number(glass.shadow.enabled && glass.shadow.value > 0) : Number(!colorMode);
    // Duplicates may share geometry but have different materials. Account
    // for the most expensive one until this placement leaves the cache.
    const previous = this.#contents.get(key)?.bytes ?? 0;
    const bytes = Math.max(previous, contentBytes(content) + extra * content.surface.data.byteLength);
    this.#bytes -= previous;
    if (bytes > MaxPreviewContentBytes) {
      this.#contents.delete(key);
      return;
    }
    this.#contents.set(key, { content, bytes });
    this.#bytes += bytes;
    for (const [oldest, entry] of this.#contents) {
      if (this.#bytes <= MaxPreviewContentBytes) {
        break;
      }
      this.discard(oldest, entry);
    }
  }

  // A drag can produce dozens of placements of the same layer. Evict
  // superseded placements before allocating their replacements, protecting
  // every layer still used by the current frame, including duplicates.
  beginFrame(layers: ReadonlyArray<SceneLayer>, scene: Scene) {
    if (!this.#contents.size) {
      return;
    }
    const keys = new Set<string>();
    for (const layer of scene.cache ? layers : []) {
      if (layer.kind === 'group') {
        for (const child of layer.children) {
          keys.add(contentKey(child, scene));
        }
      } else {
        keys.add(contentKey(layer, scene));
      }
    }
    for (const [key, entry] of this.#contents) {
      if (!keys.has(key)) {
        this.discard(key, entry);
      }
    }
  }

  private discard(key: string, { content, bytes }: { content: LayerContent; bytes: number }) {
    this.#bytes -= bytes;
    this.#contents.delete(key);
    // The shared base may outlive this placement in the raster cache.
    releaseLayerField(content.surface);
    if (!content.sharedBase) {
      this.#detached.set('layer', new WeakRef(content.surface));
    }
    const rendered = this.renders.get(content)?.rendered;
    if (rendered && rendered.surface !== content.surface) {
      this.#detached.set('shade', new WeakRef(rendered.surface));
    }
    const shadow = this.shadows.get(content);
    if (shadow) {
      this.#detached.set('shadow', new WeakRef(shadow.surface));
    }
    this.renders.delete(content);
    this.shadows.delete(content);
  }

  /** An unchanged prefix of composite operations gives the next glass layer the same sampled background. */
  compositeFeed(
    input: GlassFeed,
    rendered: RenderedLayer,
    blendMode: BlendMode,
    opacity: number,
    shadowAlpha: number,
  ): GlassFeed {
    const known = this.#feeds.get(rendered);
    if (
      known?.input === input &&
      known.blendMode === blendMode &&
      known.opacity === opacity &&
      known.shadowAlpha === shadowAlpha
    ) {
      return known;
    }
    const feed = { input, blendMode, opacity, shadowAlpha };
    this.#feeds.set(rendered, feed);
    return feed;
  }
}

// Exports and byte previews consume layers sequentially. Once positioned, the base raster
// is no longer needed, so the shadow can use its slot. The glass pass
// similarly overwrites the artwork after uploading it to Skia.
class RenderWorkspace {
  readonly #slots = new Map<'icon' | 'layer' | 'shadow', Surface>();

  take(slot: 'icon' | 'layer' | 'shadow', size: number, clear = true) {
    const known = this.#slots.get(slot);
    if (known?.width === size) {
      if (clear) {
        known.data.fill(0);
      }
      return known;
    }
    const next = createSurface(size);
    this.#slots.set(slot, next);
    return next;
  }
}

// Let idle engines give back all three planes under memory pressure.
const IdleExports = new WeakMap<ImageEngine, WeakRef<RenderWorkspace>>();

type BaseImage = { readonly surface: Surface; readonly ink: PixelRect } | { readonly pixels: PixelBuffer };

// Count actual padded dimensions, including the 4× cost of float previews.
const MaxBaseImageBytes = 64 * 1024 * 1024;
const BaseImageCache = new WeakMap<Rasterizer, Map<string, { image: Promise<BaseImage>; bytes: number }>>();
// Base rasters above the master size are expensive and only needed for the current zoom.
const MaxCachedBaseImages = 16;
const MaxCachedLargeBaseImages = 4;
// For heavy strokes draw straight into the output instead of allocating an oversized intermediate.
const MaxCachedPadding = 0.125;

/**
 * Caches unplaced rasterized layer artwork at `(fitWidth × fitHeight)`, grown by its padding, so moves/scales skip
 * main-thread round-trips.
 */
function getBaseImageSurface(
  rasterizer: Rasterizer,
  image: LoadedImage,
  width: number,
  height: number,
  compact: boolean,
) {
  let cache = BaseImageCache.get(rasterizer);
  if (!cache) {
    cache = new Map();
    BaseImageCache.set(rasterizer, cache);
  }
  const drawn = padFrame({ x: 0, y: 0, width, height }, image.padding);
  const w = Math.max(1, Math.round(drawn.width));
  const h = Math.max(1, Math.round(drawn.height));
  const key = `${compact}:${w}x${h}:${image.href}`;
  const known = cache.get(key);
  if (known) {
    cache.delete(key);
    cache.set(key, known);
    return known.image;
  }
  const pending = rasterizeImage(rasterizer, image.href, w, h, { x: 0, y: 0, width: w, height: h })
    .then((pixels): BaseImage => {
      if (compact) {
        return { pixels };
      }
      const surface = surfaceFromPixels(pixels);
      return { surface, ink: findSurfaceInk(surface) };
    })
    .catch((error: unknown) => {
      if (cache.get(key)?.image === pending) {
        cache.delete(key);
      }
      throw error;
    });
  const bytes = w * h * 4 * (compact ? 1 : Float32Array.BYTES_PER_ELEMENT);
  if (bytes > MaxBaseImageBytes) {
    return pending;
  }
  const limit = Math.max(width, height) > MinRenderSize ? MaxCachedLargeBaseImages : MaxCachedBaseImages;
  let total = bytes;
  for (const entry of cache.values()) {
    total += entry.bytes;
  }
  for (const [oldest, entry] of cache) {
    if (cache.size < limit && total <= MaxBaseImageBytes) {
      break;
    }
    cache.delete(oldest);
    total -= entry.bytes;
  }
  cache.set(key, { image: pending, bytes });
  return pending;
}

/** Liquid Composer's `buildContentCanvas`: the art fitted, placed and painted by the layer fill. */
async function buildContent(
  rasterizer: Rasterizer,
  layer: ImageLayer,
  size: number,
  adaptBg: Surface | undefined,
  workspace?: RenderWorkspace,
  cache?: PreviewLayerCache,
): Promise<LayerContent> {
  const scale = layer.layout.scale / 100;
  const offsetX = (layer.layout.x / 100) * size;
  const offsetY = (layer.layout.y / 100) * size;
  const place = (x: number, y: number, width: number, height: number): Placement => ({
    x: size / 2 + offsetX + (x - size / 2) * scale,
    y: size / 2 + offsetY + (y - size / 2) * scale,
    width: width * scale,
    height: height * scale,
  });
  const canvas = place(0, 0, size, size);
  const { image, fill } = layer;
  const { rotation } = layer.layout;

  if (image) {
    const fit = image.width > 0 && image.height > 0 ? Math.min(size / image.width, size / image.height) : 1;
    const width = image.width > 0 ? image.width * fit : size;
    const height = image.height > 0 ? image.height * fit : size;
    const frame = padFrame(place((size - width) / 2, (size - height) / 2, width, height), image.padding);
    const adapt =
      adaptBg !== undefined &&
      (fill.type === 'none' ? image.kind === 'svg' && (await isLightArt(rasterizer, image)) : isLightFill(fill));
    // Reuse a cached base raster when not upscaling past `size` (avoids worker→main-thread readbacks on move/scale).
    let surface: Surface;
    if (!rotation && image.padding <= MaxCachedPadding && width * scale <= size && height * scale <= size) {
      const source = await getBaseImageSurface(rasterizer, image, width, height, !!workspace);
      const raster = 'pixels' in source ? source.pixels : source.surface;
      const fullSize = raster.width === size && raster.height === size;
      const isIdentity =
        fullSize &&
        Math.abs(frame.x) < 1e-6 &&
        Math.abs(frame.y) < 1e-6 &&
        Math.abs(frame.width - size) < 1e-6 &&
        Math.abs(frame.height - size) < 1e-6;
      if (isIdentity) {
        if ('pixels' in source) {
          surface = surfaceFromPixels(
            source.pixels,
            workspace?.take('layer', size) ?? cache?.takeOutput('layer', size),
          );
        } else if (fill.type === 'none' && !adapt) {
          return { surface: source.surface, sharedBase: true, frame };
        } else {
          surface = cloneSurface(source.surface);
        }
      } else {
        const base =
          'pixels' in source
            ? surfaceFromPixels(source.pixels, fullSize ? workspace?.take('shadow', size) : undefined)
            : source.surface;
        const ink = 'ink' in source ? source.ink : findSurfaceInk(base);
        surface = placeSurface(
          base,
          size,
          size,
          frame,
          ink,
          workspace?.take('layer', size) ?? cache?.takeOutput('layer', size),
        );
      }
    } else {
      surface = surfaceFromPixels(
        await rasterizeImage(rasterizer, image.href, size, size, frame, rotation),
        workspace?.take('layer', size) ?? cache?.takeOutput('layer', size),
      );
    }
    const paintAlpha = paintContent(surface, fill, adapt ? adaptBg : undefined, canvas);
    return { surface, paintAlpha, frame: rotatedFrame(frame, rotation) };
  }

  const adapt = adaptBg !== undefined && isLightFill(fill);
  if (!adapt && fill.type === 'none') {
    return { surface: createSurface(size), frame: canvas };
  }
  const turn = rotation ? ` rotate(${rotation})` : '';
  const transform = `translate(${size / 2 + offsetX} ${size / 2 + offsetY})${turn} scale(${scale}) translate(${-size / 2} ${-size / 2})`;
  const surface = surfaceFromPixels(
    await rasterizeSquircle(rasterizer, size, transform),
    workspace?.take('layer', size) ?? cache?.takeOutput('layer', size),
  );
  const paintAlpha = paintContent(surface, fill, adapt ? adaptBg : undefined, canvas);
  return { surface, paintAlpha, frame: rotatedFrame(canvas, rotation) };
}

/** Lighting and shadow bounds follow the placed image after rotation. */
function rotatedFrame(frame: Placement, rotation: number): Placement {
  if (!rotation) {
    return frame;
  }
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  const width = frame.width * cos + frame.height * sin;
  const height = frame.width * sin + frame.height * cos;
  return { x: frame.x + (frame.width - width) / 2, y: frame.y + (frame.height - height) / 2, width, height };
}

/** Replace the paint inside the artwork's alpha mask. Layer opacity is applied after shading. */
function paintContent(surface: Surface, fill: FillSpec, adaptBg: Surface | undefined, canvas: Placement) {
  const size = surface.width;
  let paintAlpha: LayerContent['paintAlpha'];
  if (fill.type === 'solid') {
    const [red, green, blue, opacity] = parseColor(fill.color);
    if (opacity < 1) {
      paintAlpha = opacity;
    }
    const data = surface.data;
    for (let index = 0; index < data.length; index += 4) {
      const alpha = (data[index + 3] ?? 0) * opacity;
      data[index] = red * alpha;
      data[index + 1] = green * alpha;
      data[index + 2] = blue * alpha;
      data[index + 3] = alpha;
    }
  } else if (fill.type === 'gradient') {
    const paint = createSurface(size);
    fillLinearGradient(paint, fill, canvas);
    if (fill.stops.some(({ color }) => parseColor(color)[3] < 1)) {
      paintAlpha = new Float32Array(size * size);
      for (let i = 0; i < paintAlpha.length; i++) {
        paintAlpha[i] = paint.data[i * 4 + 3] ?? 0;
      }
    }
    composite(surface, paint, 'source-in');
  }
  if (adaptBg) {
    composite(surface, placeSurface(adaptBg, size, size, canvas), 'source-atop');
  }
  return paintAlpha;
}

function isLightColor(color: string) {
  const [red, green, blue] = parseColor(color);
  return getHslLightness(red, green, blue) >= DarkAdaptLight;
}

function isLightFill(fill: FillSpec) {
  if (fill.type === 'solid') {
    return isLightColor(fill.color);
  }
  return fill.type === 'gradient' && fill.stops.every((stop) => isLightColor(stop.color));
}

/** True when every visible pixel of the art, stretched to 64 × 64, is light. */
async function isLightArt(rasterizer: Rasterizer, image: LoadedImage) {
  const probe = LightArtProbeSize;
  const { data } = await rasterizeImage(rasterizer, image.href, probe, probe, {
    x: 0,
    y: 0,
    width: probe,
    height: probe,
  });
  for (let index = 0; index < data.length; index += 4) {
    if ((data[index + 3] ?? 0) > ProbeMinAlpha) {
      const lightness = getHslLightness(data[index] ?? 0, data[index + 1] ?? 0, data[index + 2] ?? 0) / 255;
      if (lightness < DarkAdaptLight) {
        return false;
      }
    }
  }
  return true;
}

/** Liquid Composer's flat Clear mask of content without glass: R = 0.85 · luma, G = 1, B = 0, alpha kept. */
function encodeClearContent(content: Surface): Surface {
  const encoded = createSurface(content.width, content.height);
  const source = content.data;
  const target = encoded.data;
  for (let index = 0; index < source.length; index += 4) {
    const alpha = source[index + 3] ?? 0;
    target[index] =
      ClearMode.contentLightening * getLuma(source[index] ?? 0, source[index + 1] ?? 0, source[index + 2] ?? 0);
    target[index + 1] = alpha;
    target[index + 3] = alpha;
  }
  return encoded;
}

// ── Layer shadow ──

interface RenderedShadow {
  /** Black with the shadow in alpha, at render size. */
  readonly surface: Surface;
  readonly alpha: number;
  readonly rect: PixelRect;
}

const ShadowRingCount = 1 + ShadowRingScales.length * ShadowRingSteps;
const ShadowUnitOffsetsX = new Float32Array(ShadowRingCount);
const ShadowUnitOffsetsY = new Float32Array(ShadowRingCount);
{
  let cursor = 1;
  for (const ringScale of ShadowRingScales) {
    for (let step = 0; step < ShadowRingSteps; step++) {
      const angle = (2 * Math.PI * step) / ShadowRingSteps;
      ShadowUnitOffsetsX[cursor] = ringScale * Math.cos(angle);
      ShadowUnitOffsetsY[cursor] = ringScale * Math.sin(angle);
      cursor++;
    }
  }
}

/**
 * Liquid Composer's `layerShadow`: the art where it lies within a ring of its own outside, blurred and dropped
 * down, built at 512 pixels or less. Uses a 2D summed-area table to skip interior pixels far from the edge.
 */
function buildLayerShadow(
  layer: ImageLayer,
  content: LayerContent,
  size: number,
  translucency: number,
  cache: PreviewLayerCache | undefined,
  workspace?: RenderWorkspace,
): (RenderedShadow & { readonly overdraw: number }) | undefined {
  const { shadow } = layer.glass;
  if (!shadow.enabled || shadow.value <= 0) {
    return undefined;
  }
  const alpha = Math.min(1, (LayerShadow.neutralOpacity * shadow.value) / 100);
  const overdraw = Math.min(1, translucency / LayerShadow.translucencyForMaxOverdraw) * LayerShadow.maxOverdraw;
  const geometry =
    cache?.shadows.get(content) ??
    buildShadowGeometry(layer, content, size, workspace?.take('shadow', size) ?? cache?.takeOutput('shadow', size));
  cache?.shadows.set(content, geometry);
  return { ...geometry, alpha, overdraw };
}

// Shadow ring construction is synchronous. Both scratch planes are dead
// before the next layer, and the liveness of the editor need not pin them.
const shadowScratch = new Map<'alpha' | 'outside', WeakRef<Float32Array<ArrayBuffer>>>();
function shadowPlane(slot: 'alpha' | 'outside', length: number) {
  const prior = shadowScratch.get(slot)?.deref();
  if (prior && prior.length >= length) {
    return prior.subarray(0, length).fill(0);
  }
  const next = new Float32Array(length);
  shadowScratch.set(slot, new WeakRef(next));
  return next;
}

function buildShadowGeometry(layer: ImageLayer, content: LayerContent, size: number, target?: Surface): ShadowGeometry {
  const work = Math.min(size, ShadowWorkSize);
  const q = work / size;
  const u = work / CanvasPoints;
  const ring = LayerShadow.ringWidth * u;
  const offsetY = LayerShadow.offsetY * u;
  const blurPx = Math.min(LayerShadow.radius, 1) * Material.blurMax * u;
  const pad = Math.ceil(offsetY + 3 * blurPx);
  const side = work + 2 * pad;
  const { frame } = content;
  const inside = frame.x >= 0 && frame.y >= 0 && frame.x + frame.width <= size && frame.y + frame.height <= size;
  const dx = inside ? Math.round((layer.layout.x / 100) * size) : 0;
  const dy = inside ? Math.round((layer.layout.y / 100) * size) : 0;

  const artAlpha = placeAlphaFromSurface(
    content.surface,
    side,
    side,
    {
      x: pad - dx * q,
      y: pad - dy * q,
      width: work,
      height: work,
    },
    shadowPlane('alpha', side * side),
  );

  // Only the ring surrounding nonempty artwork contributes to a shadow. Include
  // its bilinear halo but leave the rest of the work plane unallocated.
  let artMinX = side;
  let artMinY = side;
  let artMaxX = -1;
  let artMaxY = -1;
  for (let y = 0; y < side; y++) {
    const row = y * side;
    let left = 0;
    while (left < side && !artAlpha[row + left]) {
      left++;
    }
    if (left === side) {
      continue;
    }
    let right = side - 1;
    while (right > left && !artAlpha[row + right]) {
      right--;
    }
    artMinX = Math.min(left, artMinX);
    artMaxX = Math.max(right, artMaxX);
    artMinY = Math.min(y, artMinY);
    artMaxY = y;
  }
  if (artMaxX < 0) {
    return { surface: target ?? createSurface(size), rect: { x0: 0, y0: 0, x1: 0, y1: 0 } };
  }
  const ringReach = Math.ceil(ring) + 1;
  const originX = artMinX - ringReach;
  const originY = artMinY - ringReach;
  const stride = artMaxX + ringReach + 1 - originX;
  const rows = artMaxY + ringReach + 1 - originY;
  const outside = shadowPlane('outside', stride * rows);
  const clipStart = inside ? 0 : pad;
  const clipEnd = side - clipStart;
  const fromX = Math.max(clipStart - originX, 0);
  const toX = Math.min(clipEnd - originX, stride);
  for (let y = 0; y < rows; y++) {
    const srcY = originY + y;
    if (srcY < clipStart) {
      continue;
    }
    if (srcY >= clipEnd) {
      break;
    }
    const row = y * stride;
    const src = srcY * side + originX;
    for (let x = fromX; x < toX; x++) {
      outside[row + x] = 1 - (artAlpha[src + x] ?? 0);
    }
  }

  // A ring's bilinear sample offsets and fractions are identical at every integer pixel.
  const offsets = new Int32Array(ShadowRingCount);
  const fractionsX = new Float64Array(ShadowRingCount);
  const fractionsY = new Float64Array(ShadowRingCount);
  for (let i = 1; i < ShadowRingCount; i++) {
    const x = -Math.fround((ShadowUnitOffsetsX[i] ?? 0) * ring);
    const y = -Math.fround((ShadowUnitOffsetsY[i] ?? 0) * ring);
    offsets[i] = Math.floor(y) * stride + Math.floor(x);
    fractionsX[i] = x - Math.floor(x);
    fractionsY[i] = y - Math.floor(y);
  }
  // The ring replaces the artwork alpha in place.
  const plane = artAlpha;
  shadowRing(plane, side, artMinX, artMinY, outside, stride, ringReach, offsets, fractionsX, fractionsY);
  let planeMinX = side,
    planeMinY = side,
    planeMaxX = -1,
    planeMaxY = -1;
  for (let y = artMinY; y <= artMaxY; y++) {
    for (let x = artMinX; x <= artMaxX; x++) {
      const val = plane[y * side + x] ?? 0;
      if (val > 0) {
        if (x < planeMinX) {
          planeMinX = x;
        }
        if (x > planeMaxX) {
          planeMaxX = x;
        }
        if (y < planeMinY) {
          planeMinY = y;
        }
        if (y > planeMaxY) {
          planeMaxY = y;
        }
      }
    }
  }

  if (planeMaxX < 0) {
    return { surface: target ?? createSurface(size), rect: { x0: 0, y0: 0, x1: 0, y1: 0 } };
  }

  const blurMargin = Math.ceil(3 * blurPx) + 2;
  const blurRect: PixelRect = {
    x0: Math.max(0, planeMinX - blurMargin),
    y0: Math.max(0, planeMinY - blurMargin),
    x1: Math.min(side, planeMaxX + 1 + blurMargin),
    y1: Math.min(side, planeMaxY + 1 + blurMargin),
  };
  blurPlanes(plane, side, 1, blurPx, blurRect);

  // Blurring before the drop equals the reference's drop before blurring: the padding holds the whole blur.
  const placed = placeAlphaToSurface(
    plane,
    side,
    size,
    size,
    {
      x: dx - pad / q,
      y: dy - pad / q + offsetY / q,
      width: side / q,
      height: side / q,
    },
    blurRect,
    target,
  );
  return placed;
}

// ── Layer ──

interface Scene {
  readonly workspace?: RenderWorkspace;
  readonly size: number;
  readonly mode: AppearanceMode;
  readonly colorMode: boolean;
  readonly transparent: boolean;
  readonly iconBright: boolean;
  /** The light background, for art Dark draws with it; set only in Dark. */
  readonly adaptBg: Surface | undefined;
  readonly adaptKey: LinearGradient | null;
  readonly cache: PreviewLayerCache | undefined;
  readonly rasterizer: Rasterizer;
}

interface RenderedLayer {
  readonly surface: Surface;
  readonly shadow: RenderedShadow | undefined;
  readonly rect?: PixelRect;
}

function resolvePlacement(
  specular: GlassState['specular'],
  colorMode: boolean,
  iconBright: boolean,
): DarklightPlacement {
  if (specular === false) {
    return 'off';
  }
  if (specular !== true) {
    return specular;
  }
  return colorMode && iconBright ? 'inside' : 'outside';
}

function contentKey(layer: ImageLayer, scene: Scene) {
  return JSON.stringify([scene.size, scene.adaptKey, layer.image?.href, layer.layout, layer.fill]);
}

async function getLayerContent(layer: ImageLayer, scene: Scene) {
  const { rasterizer, size, adaptBg, cache } = scene;
  if (!cache) {
    return buildContent(rasterizer, layer, size, adaptBg, scene.workspace);
  }
  const key = contentKey(layer, scene);
  const known = cache.get(key);
  if (known) {
    // Toggling glass changes the cost even when the artwork stays the same.
    cache.set(key, known, layer.glass, scene.colorMode);
    return known;
  }
  const content = await buildContent(rasterizer, layer, size, adaptBg, undefined, cache);
  cache.set(key, content, layer.glass, scene.colorMode);
  return content;
}

async function renderLayer(
  layer: ImageLayer,
  scene: Scene,
  background: Surface,
  shadowOpacity: number,
  feed: GlassFeed | undefined,
): Promise<RenderedLayer> {
  const content = await getLayerContent(layer, scene);
  const cache = scene.cache;
  if (!cache) {
    return shadeLayer(layer, content, scene, background, shadowOpacity);
  }
  const material = JSON.stringify([scene.mode, scene.iconBright, layer.blendMode, layer.glass, shadowOpacity]);
  const known = cache.renders.get(content);
  if (known && known.feed === feed && known.material === material) {
    return known.rendered;
  }
  // Cached shading has already been composited into an independent frame.
  // Only recycle a private output, never a surface shared with the artwork.
  let output: Surface | undefined;
  if (layer.glass.enabled && known && known.rendered.surface !== content.surface) {
    cache.renders.delete(content);
    output = known.rendered.surface;
    output.data.fill(0);
  }
  const rendered = shadeLayer(layer, content, scene, background, shadowOpacity, output);
  cache.renders.set(content, { material, feed, rendered });
  return rendered;
}

function shadeLayer(
  layer: ImageLayer,
  content: LayerContent,
  scene: Scene,
  background: Surface,
  shadowOpacity: number,
  output?: Surface,
): RenderedLayer {
  const { size, colorMode } = scene;
  const { glass } = layer;
  if (!glass.enabled) {
    return { surface: colorMode ? content.surface : encodeClearContent(content.surface), shadow: undefined };
  }

  const translucency = glass.translucency.enabled ? clamp01(glass.translucency.value / 100) : 0;
  const shadow = buildLayerShadow(layer, content, size, translucency, scene.cache, scene.workspace);
  const u = size / CanvasPoints;
  const fx = glass.effects;
  const strength = fx.refraction / 100;
  const { frame } = content;
  const params: LiquidGlassParams = {
    darkMode: scene.mode === 'dark',
    transparent: scene.transparent,
    paintAlpha: content.paintAlpha,
    blurRadiusPx: glass.blur.enabled ? Math.min(glass.blur.value / 100, 1) * Material.blurMax * u : 0,
    frostiness: colorMode ? fx.frostiness / 100 : 0,
    translucency,
    layerBounds: [frame.x / size, frame.y / size, frame.width / size, frame.height / size],
    refractionStrengthPx: glass.refractionEnabled
      ? Math.sign(strength) * Math.min(Math.abs(strength), 1) * Material.strengthMax * u
      : 0,
    refractionHeightPx: Math.min(
      Math.max((fx.bevel / 100) * size, Material.heightMin * u),
      (Material.heightMin + Material.heightRange) * u,
    ),
    aberration: glass.aberration / 100,
    lightAngle: LightAngle,
    placement: resolvePlacement(glass.specular, colorMode, scene.iconBright),
    lightIntensity: glass.specularIntensity / 100,
    keyGain: fx.keyHighlight / 100,
    fillGain: fx.fillHighlight / 100,
    darkGain: fx.darklight / 100,
    shadowAlpha: shadow ? shadow.alpha * shadowOpacity : 0,
    overdrawAlpha: shadow && layer.blendMode === 'normal' ? shadow.alpha * shadow.overdraw : 0,
    ...(!colorMode && { clearMask: ClearMode.contentLightening }),
  };
  const { surface, rect } = renderLiquidGlassWithBounds(
    content.surface,
    background,
    shadow?.surface,
    params,
    scene.cache !== undefined,
    getSkia(),
    scene.workspace ? content.surface : (output ?? scene.cache?.takeOutput('shade', size)),
  );
  return { surface, shadow, rect };
}

// ── Icon ──

/** Reuse unchanged artwork and shadow geometry across successive preview frames. */
export function createIconPreviewRenderer(rasterizer: Rasterizer) {
  return createPreviewSession(rasterizer, (surface) => surface);
}

function createPreviewSession<T>(rasterizer: Rasterizer, finish: (surface: Surface) => T, compact = false) {
  // Sidebar and variant thumbnails arrive between edits. Give them a separate
  // working set so changing their size cannot evict the canvas or its prefix.
  const canvas = new PreviewLayerCache(compact);
  const thumbnails = new PreviewLayerCache(compact);
  return async (recipe: NativeRecipe, options: IconRenderOptions) => {
    const cache = options.size < 256 ? thumbnails : canvas;
    // Concurrent callers must never overwrite an in-flight layer's pixels.
    const frame = cache.active ? new PreviewLayerCache(compact) : cache;
    frame.active = true;
    try {
      return finish(await renderSurface(recipe, options, rasterizer, frame));
    } finally {
      frame.active = false;
    }
  };
}

/** Converts a premultiplied float surface [0, 1] directly to straight 8-bit RGBA for zero-copy canvas display. */
function surfaceToStraightRgba(data: Float32Array): Uint8ClampedArray<ArrayBuffer> {
  const output = new Uint8ClampedArray(data.length);
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3] ?? 0;
    if (alpha <= 0) {
      continue;
    }
    if (alpha === 1) {
      output[index] = ((data[index] ?? 0) * 255 + 0.5) | 0;
      output[index + 1] = ((data[index + 1] ?? 0) * 255 + 0.5) | 0;
      output[index + 2] = ((data[index + 2] ?? 0) * 255 + 0.5) | 0;
      output[index + 3] = 255;
      continue;
    }
    const clampedAlpha = alpha > 1 ? 1 : alpha;
    const inv = 255 / alpha;
    output[index] = Math.round((data[index] ?? 0) * inv);
    output[index + 1] = Math.round((data[index + 1] ?? 0) * inv);
    output[index + 2] = Math.round((data[index + 2] ?? 0) * inv);
    output[index + 3] = Math.round(clampedAlpha * 255);
  }
  return output;
}

/** Only discard an explicit plate from the cache key when it produces the exact implicit background. */
function matchesSolidBackground(plate: Surface, gradient: LinearGradient) {
  const color = gradient.stops[0]?.color;
  if (!color || gradient.stops.some((stop) => stop.color !== color)) {
    return false;
  }
  const [r, g, b] = parseColor(color).map(Math.fround);
  const data = plate.data;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== r || data[i + 1] !== g || data[i + 2] !== b || data[i + 3] !== 1) {
      return false;
    }
  }
  return true;
}

function isOpaque(surface: Surface) {
  for (let i = 3; i < surface.data.length; i += 4) {
    if (surface.data[i] !== 1) {
      return false;
    }
  }
  return true;
}

/** Renders `recipe` at exactly `options.size` with `rasterizer` drawing its images, as a premultiplied surface. */
export function renderIconSurface(
  recipe: NativeRecipe,
  options: IconRenderOptions,
  rasterizer: Rasterizer,
): Promise<Surface> {
  return renderSurface(recipe, options, rasterizer);
}

function renderSurface(
  recipe: NativeRecipe,
  options: IconRenderOptions,
  rasterizer: Rasterizer,
  cache?: PreviewLayerCache,
): Promise<Surface>;
function renderSurface(
  recipe: NativeRecipe,
  options: IconRenderOptions,
  rasterizer: Rasterizer,
  cache: undefined,
  prefixes: PreviewPrefixCache | undefined,
  workspace: RenderWorkspace,
): Promise<PixelBuffer>;
async function renderSurface(
  recipe: NativeRecipe,
  options: IconRenderOptions,
  rasterizer: Rasterizer,
  cache?: PreviewLayerCache,
  prefixes = cache?.prefix,
  workspace?: RenderWorkspace,
): Promise<Surface | PixelBuffer> {
  // Start the artwork module while CanvasKit compiles and the SVG bounds are measured.
  const [layers] = await Promise.all([
    loadLayers(recipe.layers ?? [], rasterizer),
    loadSkia(),
    import('./skia-artwork.ts'),
  ]);
  const { size, mode, bare, adaptDarkArtwork = true } = options;
  const isClear = mode === 'clear' || mode === 'clearDark';

  const hasVisibleGroup = layers.some((layer) => layer.visible && layer.kind === 'group');
  const gradient = getBackgroundGradient(recipe.background);
  const foregroundOnly = bare && (options.enclosure === 'transparent' || options.enclosure === undefined);
  const transparent =
    foregroundOnly || (mode === 'default' && gradient.stops.some(({ color }) => parseColor(color)[3] < 1));
  // Bare compositions already include their plate in the layer stack. Sampling a second
  // copy underneath it would increase the opacity of translucent colors behind glass.
  const emptyBase = bare && transparent;
  // A normal, fully opaque plate replaces every background pixel. Square and
  // squircle exports can then share the drawing before enclosure lighting.
  const bottom = layers[0];
  let plate: LayerContent | undefined;
  let opaquePlate = false;
  let implicit = false;
  if (
    prefixes &&
    !cache &&
    !hasVisibleGroup &&
    mode === 'default' &&
    !transparent &&
    bottom?.kind === 'layer' &&
    bottom.visible &&
    !bottom.glass.enabled &&
    bottom.opacity === 100 &&
    bottom.blendMode === 'normal'
  ) {
    // A reused prefix already contains this plate. Keep its classification
    // without expanding the RGBA bytes into a float surface on every frame.
    const key = JSON.stringify([bottom, size, gradient]);
    if (prefixes.plate?.key === key) {
      opaquePlate = prefixes.plate.opaque;
      implicit = prefixes.plate.implicit;
    } else {
      plate = await buildContent(rasterizer, bottom, size, undefined, workspace);
      opaquePlate = isOpaque(plate.surface);
      implicit = opaquePlate && matchesSolidBackground(plate.surface, gradient);
      prefixes.plate = { key, opaque: opaquePlate, implicit };
    }
  }
  const separateRunningBg = (bare && !transparent && !opaquePlate) || hasVisibleGroup;
  const sceneKey =
    cache || prefixes
      ? JSON.stringify([mode, size, emptyBase ? null : gradient, adaptDarkArtwork, transparent, foregroundOnly])
      : '';
  const plan = prefixes?.plan(sceneKey, layers, size, separateRunningBg);
  let drawingKey: string | undefined;
  if (plan && prefixes && !cache && mode === 'default' && !transparent && (opaquePlate || !bare)) {
    drawingKey = JSON.stringify([sceneKey, implicit ? plan.keys.slice(1) : plan.keys]);
    if (bare && prefixes.unmasked?.key === drawingKey) {
      const pixels = prefixes.unmasked.pixels;
      return { ...pixels, data: pixels.data.slice() };
    }
  }
  const reuse = plan?.reusable;
  const spare = plan && prefixes?.takeSurface(size);
  // Byte previews can recycle the final canvas on every frame. Keep layer
  // inputs separate for incremental shading while a glass layer fits the
  // budget. Large previews and batch exports overwrite layers in place.
  const retainLayers = cache && (!cache.compact || size * size * GlassBytesPerPixel <= MaxPreviewContentBytes);
  const planes = cache?.compact ? (cache.workspace?.deref() ?? new RenderWorkspace()) : workspace;
  if (cache?.compact && planes) {
    cache.workspace = new WeakRef(planes);
  }
  const glassBg = planes?.take('icon', size, !reuse) ?? createSurface(size);
  if (reuse) {
    glassBg.data.set(reuse.surface.data);
  } else if (!emptyBase) {
    buildGlassBackground(size, mode, gradient, glassBg);
  }
  const iconBright = reuse?.iconBright ?? getCornerLuma(glassBg) >= ChicletMinBrightLuma;
  const adaptBg =
    mode === 'dark' && adaptDarkArtwork && !foregroundOnly ? getAdaptBackground(gradient, size) : undefined;
  const scene: Scene = {
    workspace: retainLayers ? undefined : planes,
    size,
    mode,
    colorMode: !isClear,
    transparent,
    iconBright,
    adaptBg,
    adaptKey: adaptBg ? gradient : null,
    cache: retainLayers ? cache : undefined,
    rasterizer,
  };

  cache?.beginFrame(layers, scene);
  const icon = !separateRunningBg ? glassBg : bare ? createSurface(size) : cloneSurface(glassBg);
  const runningBg = separateRunningBg ? glassBg : icon;
  let feedKey: GlassFeed = reuse?.feed ?? sceneKey;
  let prefix = reuse;

  for (let index = reuse?.index ?? 0; index < layers.length; index++) {
    if (plan?.captureAt === index && prefix?.index !== index && (index > 0 || (cache && !emptyBase))) {
      const feed = Symbol();
      const surface = spare ?? createSurface(size);
      surface.data.set(icon.data);
      prefix = { index, surface, iconBright, feed };
      feedKey = feed;
    }
    const layer = layers[index];
    if (!layer?.visible) {
      continue;
    }
    const opacity = layer.opacity / 100;
    if (opacity === 0) {
      continue;
    }
    if (layer.kind === 'layer') {
      const rendered: RenderedLayer =
        index === 0 && plate
          ? { surface: plate.surface, shadow: undefined }
          : await renderLayer(layer, scene, runningBg, opacity, layer.glass.enabled ? feedKey : undefined);
      if (rendered.shadow) {
        composite(icon, rendered.shadow.surface, 'multiply', rendered.shadow.alpha * opacity, rendered.shadow.rect);
        if (separateRunningBg) {
          composite(
            runningBg,
            rendered.shadow.surface,
            'multiply',
            rendered.shadow.alpha * opacity,
            rendered.shadow.rect,
          );
        }
      }
      composite(icon, rendered.surface, layer.blendMode, opacity, rendered.rect);
      if (separateRunningBg) {
        composite(runningBg, rendered.surface, layer.blendMode, opacity, rendered.rect);
      }
      feedKey =
        cache?.compositeFeed(feedKey, rendered, layer.blendMode, opacity, (rendered.shadow?.alpha ?? 0) * opacity) ??
        feedKey;
      continue;
    }

    const group = createSurface(size);
    let hasSiblings = false;
    for (const child of layer.children) {
      if (!child.visible) {
        continue;
      }
      const childOpacity = child.opacity / 100;
      if (childOpacity === 0) {
        continue;
      }
      const rendered = await renderLayer(
        child,
        scene,
        runningBg,
        childOpacity * opacity,
        child.glass.enabled ? feedKey : undefined,
      );
      if (rendered.shadow) {
        const shadowAlpha = rendered.shadow.alpha * childOpacity;
        composite(icon, rendered.shadow.surface, 'multiply', shadowAlpha * opacity, rendered.shadow.rect);
        composite(runningBg, rendered.shadow.surface, 'multiply', shadowAlpha * opacity, rendered.shadow.rect);
        if (hasSiblings) {
          // Only earlier siblings receive this shadow. After both backgrounds
          // have consumed it, a workspace shadow can be masked in place.
          const siblings = scene.workspace ? rendered.shadow.surface : cloneSurface(rendered.shadow.surface);
          composite(siblings, group, 'destination-in');
          composite(group, siblings, 'multiply', shadowAlpha, rendered.shadow.rect);
        }
      }
      composite(group, rendered.surface, child.blendMode, childOpacity, rendered.rect);
      hasSiblings = true;
      const blendMode = layer.blendMode === 'normal' ? child.blendMode : layer.blendMode;
      composite(runningBg, rendered.surface, blendMode, childOpacity * opacity, rendered.rect);
      feedKey =
        cache?.compositeFeed(
          feedKey,
          rendered,
          blendMode,
          childOpacity * opacity,
          (rendered.shadow?.alpha ?? 0) * childOpacity * opacity,
        ) ?? feedKey;
    }
    composite(icon, group, layer.blendMode, opacity);
  }

  if (plan) {
    if (drawingKey && !bare && prefixes) {
      prefixes.unmasked = { key: drawingKey, pixels: surfaceToPixels(icon) };
    } else if (drawingKey && bare && reuse && prefix && prefix.index < layers.length) {
      // After reusing an underlay for a full-bleed master, keep the completed
      // drawing in the same allocation. A matching rounded export then only
      // needs the enclosure pass, without another glass or shadow workspace.
      prefix.surface.data.set(icon.data);
      prefix = { ...prefix, index: layers.length };
    }
    prefixes?.commit({ scene: plan.scene, layers: plan.keys, prefix });
  }
  await finishIcon(icon, options, rasterizer);
  return workspace ? surfaceToPixels(icon) : icon;
}

async function finishIcon(icon: Surface, options: IconRenderOptions, rasterizer: Rasterizer) {
  const { bare, size, mode } = options;
  const isClear = mode === 'clear' || mode === 'clearDark';
  if (!bare && !options.flat) {
    const mask = await getSquircleMask(rasterizer, size);
    applyChicletHighlights(icon, getChicletHighlights(size, isClear, mask), isClear);
  }
  if (isClear) {
    composeClear(icon, mode === 'clear' ? MitigatedChiclet.clearLight : MitigatedChiclet.clearDark);
  }
  if (!bare) {
    const mask = await getSquircleMask(rasterizer, size);
    applySquircleMask(icon, getSquircleKeep(size, mask));
  }
  return icon;
}

/** Renders `recipe` as a PNG of `options.size`, drawn at 1024 pixels or more and downscaled with Lanczos. */
export async function renderIconPng(
  recipe: NativeRecipe,
  options: IconRenderOptions,
  engine: ImageEngine,
): Promise<Uint8Array> {
  const renderSize = Math.max(options.size, MinRenderSize);
  // One 16 MiB prefix and one 4 MiB square image per engine.
  // Oversized exports and per-layer preview data stay out of this cache.
  let prefixes: PreviewPrefixCache | undefined;
  if (renderSize === MinRenderSize && ((recipe.layers?.length ?? 0) > 1 || !options.bare)) {
    prefixes = ExportPrefixes.get(engine) ?? new PreviewPrefixCache();
    ExportPrefixes.set(engine, prefixes);
  }
  // Lease exclusive buffers, including across awaits and concurrent exports.
  const workspace = IdleExports.get(engine)?.deref() ?? new RenderWorkspace();
  IdleExports.delete(engine);
  let pixels: PixelBuffer;
  try {
    pixels = await renderSurface(recipe, { ...options, size: renderSize }, engine, undefined, prefixes, workspace);
  } finally {
    if (renderSize === MinRenderSize) {
      IdleExports.set(engine, new WeakRef(workspace));
    }
  }
  return engine.encodeRender(pixels, options.size);
}

function buildGlassBackground(size: number, mode: AppearanceMode, gradient: LinearGradient, background: Surface) {
  if (mode === 'clear' || mode === 'clearDark') {
    fillSolid(background, ClearMaskBackground);
  } else {
    fillLinearGradient(background, mode === 'dark' ? verticalGradient(SystemDarkGradient) : gradient, {
      x: 0,
      y: 0,
      width: size,
      height: size,
    });
  }
}

/** The highest Rec. 709 luma of the four plate corners, read as 8-bit like a canvas. */
function getCornerLuma(surface: Surface) {
  const last = surface.width - 1;
  const corners = [0, last, last * surface.width, last * surface.width + last];
  return Math.max(
    ...corners.map((pixel) => {
      const index = pixel * 4;
      const alpha = surface.data[index + 3] ?? 0;
      const channel = (offset: number) => (alpha > 0 ? quantize((surface.data[index + offset] ?? 0) / alpha) : 0);
      return getLuma(channel(0), channel(1), channel(2));
    }),
  );
}

/** Rounds to 8 bits, like a canvas read. */
function quantize(value: number) {
  return Math.round(clamp01(value) * 255) / 255;
}

/** The light background when its 16 × 16 average is light enough for Dark to draw light art with it. */
function getAdaptBackground(gradient: LinearGradient, size: number): Surface | undefined {
  const light = createSurface(size);
  fillLinearGradient(light, gradient, { x: 0, y: 0, width: size, height: size });
  const sum = [0, 0, 0];
  const probe = BackgroundProbeSize;
  for (let row = 0; row < probe; row++) {
    const y = Math.min(size - 1, Math.floor(((row + 0.5) * size) / probe));
    for (let column = 0; column < probe; column++) {
      const x = Math.min(size - 1, Math.floor(((column + 0.5) * size) / probe));
      const index = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        sum[channel] = (sum[channel] ?? 0) + Math.round((light.data[index + channel] ?? 0) * 255);
      }
    }
  }
  const [red = 0, green = 0, blue = 0] = sum.map((total) => total / (probe * probe) / 255);
  return getHslLightness(red, green, blue) >= DarkAdaptBackgroundMin ? light : undefined;
}

// ── Plate ──

interface ChicletAccumulators {
  /** Pixel indices (into a `size × size` image) that have any light or dark highlight. */
  readonly indices: Int32Array;
  readonly light: Float32Array;
  readonly dark: Float32Array;
}

// GPU previews and software exports can have different edge coverage at
// the same size. Derived masks must follow the actual coverage buffer.
const ChicletCache = new WeakMap<Float32Array, Map<boolean, ChicletAccumulators>>();

/**
 * Liquid Composer's `getChicletHighlights`: for each highlight, a band inside the squircle edge times a conic
 * falloff around the light, added up into a light and a dark accumulator. Stroked rings become an analytic band
 * over the squircle's distance field.
 */
function getChicletHighlights(size: number, clear: boolean, mask: Float32Array): ChicletAccumulators {
  const cache = ChicletCache.get(mask) ?? new Map<boolean, ChicletAccumulators>();
  const known = cache.get(clear);
  if (known) {
    return known;
  }
  const set: ReadonlyArray<ChicletHighlight> = clear ? ChicletClearHighlights : ChicletHighlights;
  const scale = size / CanvasPoints;
  const reach = Math.max(...set.map((spec) => spec.distance)) * scale + ChicletMargin;
  const distance = buildSignedDistances(mask, size, size, { x0: 0, y0: 0, x1: size, y1: size }, reach);
  const center = size / 2;
  const specs = set
    .toSorted((a, b) => a.distance - b.distance || a.bias - b.bias)
    .map((spec) => ({
      ...spec,
      band: createBand(spec.distance * scale, spec.bias),
      angle: ChicletLightLongitude + spec.angleFromKey - Math.PI / 2,
      cosSpread: Math.cos((spec.spreadDeg * Math.PI) / 180),
    }));
  // Only a thin band reaches the highlights. Compute the angle once per
  // covered pixel and accumulate in the original order and float precision.
  let capacity = 0;
  for (let i = 0; i < distance.length; i++) {
    if (Math.abs(distance[i] ?? reach) < reach) {
      capacity++;
    }
  }
  const indices = new Int32Array(capacity);
  const sparseLight = new Float32Array(capacity);
  const sparseDark = new Float32Array(capacity);
  let cursor = 0;
  for (let i = 0; i < distance.length; i++) {
    const depth = Math.abs(distance[i] ?? reach);
    if (depth >= reach) {
      continue;
    }
    const phi = Math.atan2(Math.floor(i / size) + 0.5 - center, (i % size) + 0.5 - center);
    let light = 0;
    let dark = 0;
    for (const spec of specs) {
      const covered = spec.band(depth);
      if (covered <= 0) {
        continue;
      }
      const highlight = covered * Math.max(0, (Math.cos(phi - spec.angle) - spec.cosSpread) / (1 - spec.cosSpread));
      let accumulated = spec.dark ? dark : light;
      for (let remaining = spec.opacity; remaining > 0; remaining--) {
        accumulated = Math.min(1, accumulated + Math.min(1, remaining) * highlight);
      }
      if (spec.dark) {
        dark = Math.fround(accumulated);
      } else {
        light = Math.fround(accumulated);
      }
    }
    if (light > 0 || dark > 0) {
      indices[cursor] = i;
      sparseLight[cursor] = light;
      sparseDark[cursor] = dark;
      cursor++;
    }
  }
  const entry: ChicletAccumulators = {
    indices: indices.subarray(0, cursor),
    light: sparseLight.subarray(0, cursor),
    dark: sparseDark.subarray(0, cursor),
  };
  cache.set(clear, entry);
  ChicletCache.set(mask, cache);
  return entry;
}

/**
 * The band of `drawChicletBand` at distance `depth` from the edge: strokes j = 1 … rings of half-width
 * j · h / rings, each adding (level(j) − level(j + 1)) / 255, with one pixel of antialiasing.
 */
function createBand(width: number, bias: number) {
  const rings = Math.ceil(width);
  const amount = 1 / bias - 2;
  const level = (ring: number) => {
    const t = 1 - (ring - 0.5) / rings;
    return ring > rings ? 0 : Math.round((255 * t) / (1 + (1 - t) * amount));
  };
  const levels = Array.from({ length: rings + 1 }, (_, index) => level(index + 1));
  const weights = levels.slice(0, -1).map((value, index) => (value - (levels[index + 1] ?? 0)) / 255);
  return (depth: number) => {
    if (depth >= width + 0.5) {
      return 0;
    }
    let total = 0;
    const first = Math.max(0, Math.floor(((depth - 0.5) * rings) / width) - 1);
    for (let index = first; index < rings; index++) {
      const halfWidth = ((index + 1) * width) / rings;
      const coverage = halfWidth - depth + 0.5;
      if (coverage >= 1) {
        // Fully covered rings sum to this level because consecutive weights share an endpoint.
        return total + (levels[index] ?? 0) / 255;
      }
      total += (weights[index] ?? 0) * Math.max(0, coverage);
    }
    return total;
  };
}

/** Adds the light highlights (white, or blue in the Clear mask) and subtracts the dark ones. */
function applyChicletHighlights(icon: Surface, highlights: ChicletAccumulators, clear: boolean) {
  const data = icon.data;
  const { indices, light: lights, dark: darks } = highlights;
  for (let i = 0; i < indices.length; i++) {
    const index = (indices[i] ?? 0) * 4;
    const alpha = data[index + 3] ?? 0;
    const light = (lights[i] ?? 0) * alpha;
    const dark = (darks[i] ?? 0) * alpha;
    if (light > 0) {
      if (clear) {
        data[index + 2] = Math.min(alpha, (data[index + 2] ?? 0) + light);
      } else {
        data[index] = Math.min(alpha, (data[index] ?? 0) + light);
        data[index + 1] = Math.min(alpha, (data[index + 1] ?? 0) + light);
        data[index + 2] = Math.min(alpha, (data[index + 2] ?? 0) + light);
      }
    }
    if (dark > 0) {
      data[index] = Math.max(0, (data[index] ?? 0) - dark);
      data[index + 1] = Math.max(0, (data[index + 1] ?? 0) - dark);
      data[index + 2] = Math.max(0, (data[index + 2] ?? 0) - dark);
    }
  }
}

/**
 * Liquid Composer's `composeClear`: a flat gray plate, lightened by the R channel through a VCM, darkened by
 * the missing G and highlighted by B through another VCM.
 */
function composeClear(icon: Surface, chicletLinear: number) {
  const chiclet = chicletLinear <= SrgbLinearLimit ? 12.92 * chicletLinear : 1.055 * chicletLinear ** (1 / 2.4) - 0.055;
  const lift = vcmGray(chiclet, ClearMode.lighteningVcm) - chiclet;
  const data = icon.data;
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3] ?? 0;
    if (alpha <= 0) {
      continue;
    }
    const invAlpha = 1 / alpha;
    const red = clamp01((data[index] ?? 0) * invAlpha);
    const green = clamp01((data[index + 1] ?? 0) * invAlpha);
    const blue = clamp01((data[index + 2] ?? 0) * invAlpha);
    let gray = chiclet + ClearMode.lightening * red * lift;
    gray = Math.max(0, gray - ClearMode.darkening * (1 - green));
    gray += ClearMode.highlights * blue * (vcmGray(gray, ClearMode.highlightsVcm) - gray);
    const value = clamp01(gray) * alpha;
    data[index] = value;
    data[index + 1] = value;
    data[index + 2] = value;
  }
}

/** A VCM applied to gray. */
function vcmGray(y: number, vcm: Vcm) {
  return clamp01(vcm.black + (vcm.white - vcm.black) * y);
}

interface SquircleKeep {
  /** Pixel indices where `keep < 1` (the squircle border and transparent corners). */
  readonly indices: Int32Array;
  readonly keep: Float32Array;
}

const SquircleKeepCache = new WeakMap<Float32Array, SquircleKeep>();

/** The squircle mask multiplied by the inverse 1.2px edge feather, stored sparsely for pixels where keep < 1. */
function getSquircleKeep(size: number, mask: Float32Array): SquircleKeep {
  const known = SquircleKeepCache.get(mask);
  if (known) {
    return known;
  }
  const feather = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    feather[i] = 1 - (mask[i] ?? 0);
  }
  blurPlanes(feather, size, 1, FeatherSigma, { x0: 0, y0: 0, x1: size, y1: size });
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if ((mask[i] ?? 0) * (1 - (feather[i] ?? 0)) < 1) {
      count++;
    }
  }
  const indices = new Int32Array(count);
  const keep = new Float32Array(count);
  let cursor = 0;
  for (let i = 0; i < mask.length; i++) {
    const k = (mask[i] ?? 0) * (1 - (feather[i] ?? 0));
    if (k < 1) {
      indices[cursor] = i;
      keep[cursor] = k;
      cursor++;
    }
  }
  const entry: SquircleKeep = { indices, keep };
  SquircleKeepCache.set(mask, entry);
  return entry;
}

function applySquircleMask(icon: Surface, squircle: SquircleKeep) {
  const data = icon.data;
  const { indices, keep } = squircle;
  for (let i = 0; i < indices.length; i++) {
    const k = keep[i] ?? 0;
    const index = (indices[i] ?? 0) * 4;
    if (k === 0) {
      data[index] = 0;
      data[index + 1] = 0;
      data[index + 2] = 0;
      data[index + 3] = 0;
    } else {
      data[index] = (data[index] ?? 0) * k;
      data[index + 1] = (data[index + 1] ?? 0) * k;
      data[index + 2] = (data[index + 2] ?? 0) * k;
      data[index + 3] = (data[index + 3] ?? 0) * k;
    }
  }
}
