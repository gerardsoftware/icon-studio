// Renders a native recipe on the CPU. Ported from Liquid Composer 2.1.0 (`src/engine/IconRenderer.ts` and the
// layer defaults of `src/agent/api.ts` and `src/store/iconStore.ts`), MIT License, Copyright (c) 2026 Eddu
// (see THIRD_PARTY_NOTICES.md). A `Rasterizer` draws images and shapes; every other step runs in TS, so the
// renderer runs unchanged in Node, browsers and workers.

import type { ImageEngine, Rasterizer } from '#image-engine';
import { decodeDataUrl, encodeBase64 } from '#recipe/encoding';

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
import { renderLiquidGlassWithBounds } from './liquid-glass.ts';
import {
  blurPlanes,
  buildSignedDistances,
  clamp01,
  cloneSurface,
  composite,
  createSurface,
  fillSolid,
  fillLinearGradient,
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
import type { PixelRect, Placement, Surface } from './pixel-buffer.ts';
import type { IconRenderer, IconRenderOptions } from './renderer.ts';

/** Liquid Composer release whose material and recipe contract this renderer implements. */
export const LiquidGlassSpecVersion = '2.1.0';

export const LiquidGlassRenderer: IconRenderer = {
  info: { renderer: 'icon-studio-ts', liquidGlassSpec: LiquidGlassSpecVersion, mode: 'cpu' },
  renderPng: renderIconPng,
  createPreview: (engine) => {
    const render = createIconPreviewRenderer(engine);
    return async (recipe, options) => surfaceToStraightRgba((await render(recipe, options)).data);
  },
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
  /** A base64 data URL of the image. */
  readonly href: string;
  /** Natural size in CSS pixels, or 0 when unknown. */
  readonly width: number;
  readonly height: number;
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

/** Reads a layer `src`: inline SVG markup or a data URL, as the resolver writes them. */
async function loadImage(src: string, rasterizer: Rasterizer): Promise<LoadedImage> {
  const isDataUrl = src.startsWith('data:');
  const mimeType = isDataUrl ? (DataUrlMimeType.exec(src)?.[1] ?? '').toLowerCase() : 'image/svg+xml';
  const isSvg = mimeType === 'image/svg+xml';
  const rawBytes = isDataUrl ? decodeDataUrl(src) : new TextEncoder().encode(src);
  const bytes = isSvg ? new TextEncoder().encode(ensureSvgDimensions(new TextDecoder().decode(rawBytes))) : rawBytes;
  const { width, height } = await rasterizer.measureImage(bytes, mimeType);
  return {
    kind: isSvg ? 'svg' : 'raster',
    href: `data:${mimeType};base64,${encodeBase64(bytes)}`,
    width,
    height,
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

function rememberEnclosure<Key, Value>(cache: Map<Key, Value>, key: Key, value: Value) {
  cache.set(key, value);
  if (cache.size > MaxEnclosureCacheEntries) {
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
  readonly surface: Surface;
  /** Paint alpha is separate from the artwork's silhouette for glass edge detection. */
  readonly paintAlpha?: number | Float32Array | undefined;
  /** The placed art, in render pixels. */
  readonly frame: Placement;
}

function contentBytes({ surface, paintAlpha }: LayerContent) {
  return surface.data.byteLength + (typeof paintAlpha === 'object' ? paintAlpha.byteLength : 0);
}

const MaxPreviewContentBytes = 64 * 1024 * 1024;

// When large layers overflow the layer cache, reuse one exact composite.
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

class PreviewPrefixCache {
  #previous: PreviewComposition | undefined;

  plan(scene: string, layers: ReadonlyArray<SceneLayer>, size: number, hasSeparateBackground: boolean) {
    const bytes = size * size * 4 * Float32Array.BYTES_PER_ELEMENT;
    if (
      hasSeparateBackground ||
      size <= MinRenderSize ||
      bytes * layers.length <= MaxPreviewContentBytes ||
      bytes > MaxPreviewPrefixBytes
    ) {
      this.#previous = undefined;
      return;
    }

    const keys = layers.map((layer) => JSON.stringify(layer));
    const previous = this.#previous?.scene === scene ? this.#previous : undefined;
    let shared = 0;
    while (previous && shared < keys.length && keys[shared] === previous.layers[shared]) {
      shared++;
    }
    const captureAt = previous ? Math.min(shared, keys.length - 1) : keys.length - 1;
    const reusable = previous?.prefix && previous.prefix.index <= captureAt ? previous.prefix : undefined;
    return { scene, keys, reusable, captureAt };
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
  readonly prefix = new PreviewPrefixCache();
  readonly shadows = new WeakMap<LayerContent, ShadowGeometry>();
  readonly renders = new WeakMap<LayerContent, CachedLayerRender>();
  readonly #feeds = new WeakMap<RenderedLayer, CompositedFeed>();
  readonly #contents = new Map<string, LayerContent>();
  #bytes = 0;

  get(key: string) {
    const content = this.#contents.get(key);
    if (content) {
      this.#contents.delete(key);
      this.#contents.set(key, content);
    }
    return content;
  }

  set(key: string, content: LayerContent) {
    const bytes = contentBytes(content);
    if (bytes > MaxPreviewContentBytes) {
      return;
    }
    this.#contents.set(key, content);
    this.#bytes += bytes;
    for (const [oldest, entry] of this.#contents) {
      if (this.#bytes <= MaxPreviewContentBytes) {
        break;
      }
      this.#bytes -= contentBytes(entry);
      this.#contents.delete(oldest);
    }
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

interface BaseImage {
  readonly surface: Surface;
  readonly ink: PixelRect;
}

const BaseImageCache = new WeakMap<Rasterizer, Map<string, Promise<BaseImage>>>();
// Base rasters above the master size are expensive and only needed for the current zoom.
const MaxCachedBaseImages = 16;
const MaxCachedLargeBaseImages = 4;

/** Caches unplaced rasterized layer artwork at `(fitWidth × fitHeight)` so moves/scales skip main-thread round-trips. */
function getBaseImageSurface(rasterizer: Rasterizer, image: LoadedImage, width: number, height: number) {
  let cache = BaseImageCache.get(rasterizer);
  if (!cache) {
    cache = new Map();
    BaseImageCache.set(rasterizer, cache);
  }
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const key = `${w}x${h}:${image.href}`;
  const known = cache.get(key);
  if (known) {
    cache.delete(key);
    cache.set(key, known);
    return known;
  }
  const pending = rasterizeImage(rasterizer, image.href, w, h, { x: 0, y: 0, width: w, height: h })
    .then((pixels) => {
      const surface = surfaceFromPixels(pixels);
      return { surface, ink: findSurfaceInk(surface) };
    })
    .catch((error: unknown) => {
      cache.delete(key);
      throw error;
    });
  cache.set(key, pending);
  const limit = Math.max(w, h) > MinRenderSize ? MaxCachedLargeBaseImages : MaxCachedBaseImages;
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    cache.delete(oldest);
  }
  return pending;
}

/** Liquid Composer's `buildContentCanvas`: the art fitted, placed and painted by the layer fill. */
async function buildContent(
  rasterizer: Rasterizer,
  layer: ImageLayer,
  size: number,
  adaptBg: Surface | undefined,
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
    const frame = place((size - width) / 2, (size - height) / 2, width, height);
    const adapt =
      adaptBg !== undefined &&
      (fill.type === 'none' ? image.kind === 'svg' && (await isLightArt(rasterizer, image)) : isLightFill(fill));
    // Reuse a cached base raster when not upscaling past `size` (avoids worker→main-thread readbacks on move/scale).
    let surface: Surface;
    if (!rotation && frame.width <= size && frame.height <= size) {
      const { surface: base, ink } = await getBaseImageSurface(rasterizer, image, width, height);
      const isIdentity =
        base.width === size &&
        base.height === size &&
        Math.abs(frame.x) < 1e-6 &&
        Math.abs(frame.y) < 1e-6 &&
        Math.abs(frame.width - size) < 1e-6 &&
        Math.abs(frame.height - size) < 1e-6;
      if (isIdentity && fill.type === 'none' && !adapt) {
        return { surface: base, frame };
      }
      surface = isIdentity ? cloneSurface(base) : placeSurface(base, size, size, frame, ink);
    } else {
      surface = surfaceFromPixels(await rasterizeImage(rasterizer, image.href, size, size, frame, rotation));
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
  const surface = surfaceFromPixels(await rasterizeSquircle(rasterizer, size, transform));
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
): (RenderedShadow & { readonly overdraw: number }) | undefined {
  const { shadow } = layer.glass;
  if (!shadow.enabled || shadow.value <= 0) {
    return undefined;
  }
  const alpha = Math.min(1, (LayerShadow.neutralOpacity * shadow.value) / 100);
  const overdraw = Math.min(1, translucency / LayerShadow.translucencyForMaxOverdraw) * LayerShadow.maxOverdraw;
  const geometry = cache?.shadows.get(content) ?? buildShadowGeometry(layer, content, size);
  cache?.shadows.set(content, geometry);
  return { ...geometry, alpha, overdraw };
}

function buildShadowGeometry(layer: ImageLayer, content: LayerContent, size: number): ShadowGeometry {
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

  const artAlpha = placeAlphaFromSurface(content.surface, side, side, {
    x: pad - dx * q,
    y: pad - dy * q,
    width: work,
    height: work,
  });

  const outside = new Float32Array(side * side);
  const satStride = side + 1;
  const outsideSat = new Float64Array(satStride * satStride);
  let artMinX = side;
  let artMinY = side;
  let artMaxX = -1;
  let artMaxY = -1;
  for (let y = 0; y < side; y++) {
    const rowOffset = y * side;
    const satRow = (y + 1) * satStride;
    const satPrev = y * satStride;
    const yCovered = inside || (y >= pad && y < pad + work);
    let rowSum = 0;
    for (let x = 0; x < side; x++) {
      const a = artAlpha[rowOffset + x] ?? 0;
      if (a > 0) {
        if (x < artMinX) {
          artMinX = x;
        }
        if (x > artMaxX) {
          artMaxX = x;
        }
        if (y < artMinY) {
          artMinY = y;
        }
        if (y > artMaxY) {
          artMaxY = y;
        }
      }
      const outVal = yCovered && (inside || (x >= pad && x < pad + work)) ? 1 - a : 0;
      outside[rowOffset + x] = outVal;
      rowSum += outVal;
      outsideSat[satRow + x + 1] = (outsideSat[satPrev + x + 1] ?? 0) + rowSum;
    }
  }

  if (artMaxX < 0) {
    return { surface: createSurface(size), rect: { x0: 0, y0: 0, x1: 0, y1: 0 } };
  }

  const offsetsX = new Float32Array(ShadowRingCount);
  const offsetsY = new Float32Array(ShadowRingCount);
  for (let i = 1; i < ShadowRingCount; i++) {
    offsetsX[i] = (ShadowUnitOffsetsX[i] ?? 0) * ring;
    offsetsY[i] = (ShadowUnitOffsetsY[i] ?? 0) * ring;
  }
  const ringReach = Math.ceil(ring) + 1;
  const plane = new Float32Array(side * side);
  let planeMinX = side;
  let planeMinY = side;
  let planeMaxX = -1;
  let planeMaxY = -1;

  for (let y = artMinY; y <= artMaxY; y++) {
    const rowOffset = y * side;
    const sy0 = y > ringReach ? y - ringReach : 0;
    const sy1 = y + ringReach + 1 < side ? y + ringReach + 1 : side;
    const satRow0 = sy0 * satStride;
    const satRow1 = sy1 * satStride;
    for (let x = artMinX; x <= artMaxX; x++) {
      const index = rowOffset + x;
      const a = artAlpha[index] ?? 0;
      if (a <= 0) {
        continue;
      }
      const sx0 = x > ringReach ? x - ringReach : 0;
      const sx1 = x + ringReach + 1 < side ? x + ringReach + 1 : side;
      const outsideSum =
        (outsideSat[satRow1 + sx1] ?? 0) -
        (outsideSat[satRow0 + sx1] ?? 0) -
        (outsideSat[satRow1 + sx0] ?? 0) +
        (outsideSat[satRow0 + sx0] ?? 0);
      if (outsideSum <= 1e-6) {
        continue;
      }
      let clear = 1 - (outside[index] ?? 0);
      if (clear > 0) {
        for (let k = 1; k < ShadowRingCount; k++) {
          const px = x - (offsetsX[k] ?? 0);
          const py = y - (offsetsY[k] ?? 0);
          const left = Math.floor(px);
          const top = Math.floor(py);
          const fx = px - left;
          const fy = py - top;
          const invFx = 1 - fx;
          const invFy = 1 - fy;
          let s = 0;
          if (top >= 0 && top < side) {
            const tRow = top * side;
            if (left >= 0 && left < side) {
              s += (outside[tRow + left] ?? 0) * invFx * invFy;
            }
            if (left + 1 >= 0 && left + 1 < side) {
              s += (outside[tRow + left + 1] ?? 0) * fx * invFy;
            }
          }
          if (top + 1 >= 0 && top + 1 < side) {
            const bRow = (top + 1) * side;
            if (left >= 0 && left < side) {
              s += (outside[bRow + left] ?? 0) * invFx * fy;
            }
            if (left + 1 >= 0 && left + 1 < side) {
              s += (outside[bRow + left + 1] ?? 0) * fx * fy;
            }
          }
          clear *= 1 - s;
          if (clear <= 0) {
            break;
          }
        }
      }
      const val = a * (1 - clear);
      if (val > 0) {
        plane[index] = val;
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
    return { surface: createSurface(size), rect: { x0: 0, y0: 0, x1: 0, y1: 0 } };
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
  );
  return placed;
}

// ── Layer ──

interface Scene {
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

/** Liquid Composer's `renderLayerToCanvas` with the WebGL2 glass pass. */
async function getLayerContent(layer: ImageLayer, scene: Scene) {
  const { rasterizer, size, adaptBg, adaptKey, cache } = scene;
  if (!cache) {
    return buildContent(rasterizer, layer, size, adaptBg);
  }
  const key = JSON.stringify([size, adaptKey, layer.image?.href, layer.layout, layer.fill]);
  const known = cache.get(key);
  if (known) {
    return known;
  }
  const content = await buildContent(rasterizer, layer, size, adaptBg);
  cache.set(key, content);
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
  const rendered = shadeLayer(layer, content, scene, background, shadowOpacity);
  cache.renders.set(content, { material, feed, rendered });
  return rendered;
}

function shadeLayer(
  layer: ImageLayer,
  content: LayerContent,
  scene: Scene,
  background: Surface,
  shadowOpacity: number,
): RenderedLayer {
  const { size, colorMode } = scene;
  const { glass } = layer;
  if (!glass.enabled) {
    return { surface: colorMode ? content.surface : encodeClearContent(content.surface), shadow: undefined };
  }

  const translucency = glass.translucency.enabled ? clamp01(glass.translucency.value / 100) : 0;
  const shadow = buildLayerShadow(layer, content, size, translucency, scene.cache);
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
  );
  return { surface, shadow, rect };
}

// ── Icon ──

/** Reuse unchanged artwork and shadow geometry across successive preview frames. */
export function createIconPreviewRenderer(rasterizer: Rasterizer) {
  const cache = new PreviewLayerCache();
  return (recipe: NativeRecipe, options: IconRenderOptions) => renderSurface(recipe, options, rasterizer, cache);
}

/** Converts a premultiplied float surface [0, 1] directly to straight 8-bit RGBA for zero-copy canvas display. */
function surfaceToStraightRgba(data: Float32Array): Uint8ClampedArray<ArrayBuffer> {
  const output = new Uint8ClampedArray(data.length);
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3] ?? 0;
    if (alpha <= 0) {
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

/** Renders `recipe` at exactly `options.size` with `rasterizer` drawing its images, as a premultiplied surface. */
export function renderIconSurface(
  recipe: NativeRecipe,
  options: IconRenderOptions,
  rasterizer: Rasterizer,
): Promise<Surface> {
  return renderSurface(recipe, options, rasterizer);
}

async function renderSurface(
  recipe: NativeRecipe,
  options: IconRenderOptions,
  rasterizer: Rasterizer,
  cache?: PreviewLayerCache,
): Promise<Surface> {
  const { size, mode, bare, adaptDarkArtwork = true } = options;
  const isClear = mode === 'clear' || mode === 'clearDark';
  const layers = await loadLayers(recipe.layers ?? [], rasterizer);

  const hasVisibleGroup = layers.some((layer) => layer.visible && layer.kind === 'group');
  const gradient = getBackgroundGradient(recipe.background);
  const foregroundOnly = bare && (options.enclosure === 'transparent' || options.enclosure === undefined);
  const transparent =
    foregroundOnly || (mode === 'default' && gradient.stops.some(({ color }) => parseColor(color)[3] < 1));
  // Bare compositions already include their plate in the layer stack. Sampling a second
  // copy underneath it would increase the opacity of translucent colors behind glass.
  const emptyBase = bare && transparent;
  const separateRunningBg = (bare && !transparent) || hasVisibleGroup;
  const sceneKey = cache ? JSON.stringify([mode, size, emptyBase ? null : gradient, adaptDarkArtwork]) : '';
  const plan = cache?.prefix.plan(sceneKey, layers, size, separateRunningBg);
  const reuse = plan?.reusable;
  const glassBg = reuse
    ? cloneSurface(reuse.surface)
    : emptyBase
      ? createSurface(size)
      : buildGlassBackground(size, mode, gradient);
  const iconBright = reuse?.iconBright ?? getCornerLuma(glassBg) >= ChicletMinBrightLuma;
  const adaptBg =
    mode === 'dark' && adaptDarkArtwork && !foregroundOnly ? getAdaptBackground(gradient, size) : undefined;
  const scene: Scene = {
    size,
    mode,
    colorMode: !isClear,
    transparent,
    iconBright,
    adaptBg,
    adaptKey: adaptBg ? gradient : null,
    cache,
    rasterizer,
  };

  const icon = !separateRunningBg ? glassBg : bare ? createSurface(size) : cloneSurface(glassBg);
  const runningBg = separateRunningBg ? glassBg : icon;
  let feedKey: GlassFeed = reuse?.feed ?? sceneKey;
  let prefix = reuse;

  for (let index = reuse?.index ?? 0; index < layers.length; index++) {
    if (plan?.captureAt === index && index > 0 && prefix?.index !== index) {
      const feed = Symbol();
      prefix = { index, surface: cloneSurface(icon), iconBright, feed };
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
      const rendered = await renderLayer(layer, scene, runningBg, opacity, layer.glass.enabled ? feedKey : undefined);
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
        const siblings = cloneSurface(rendered.shadow.surface);
        composite(siblings, group, 'destination-in');
        composite(group, siblings, 'multiply', shadowAlpha, rendered.shadow.rect);
      }
      composite(group, rendered.surface, child.blendMode, childOpacity, rendered.rect);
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
  if (plan) {
    cache?.prefix.commit({ scene: plan.scene, layers: plan.keys, prefix });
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
  const surface = await renderIconSurface(recipe, { ...options, size: renderSize }, engine);
  return engine.encodeRender(surfaceToPixels(surface), options.size);
}

function buildGlassBackground(size: number, mode: AppearanceMode, gradient: LinearGradient) {
  const background = createSurface(size);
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
  return background;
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

const ChicletCache = new Map<string, ChicletAccumulators>();

/**
 * Liquid Composer's `getChicletHighlights`: for each highlight, a band inside the squircle edge times a conic
 * falloff around the light, added up into a light and a dark accumulator. Stroked rings become an analytic band
 * over the squircle's distance field.
 */
function getChicletHighlights(size: number, clear: boolean, mask: Float32Array): ChicletAccumulators {
  const key = `${size}:${clear}`;
  const known = ChicletCache.get(key);
  if (known) {
    return known;
  }
  const set: ReadonlyArray<ChicletHighlight> = clear ? ChicletClearHighlights : ChicletHighlights;
  const scale = size / CanvasPoints;
  const reach = Math.max(...set.map((spec) => spec.distance)) * scale + ChicletMargin;
  const distance = buildSignedDistances(mask, size, size, { x0: 0, y0: 0, x1: size, y1: size }, reach);
  const light = new Float32Array(size * size);
  const dark = new Float32Array(size * size);
  const center = size / 2;
  const specs = set.toSorted((a, b) => a.distance - b.distance || a.bias - b.bias);

  for (const spec of specs) {
    const band = createBand(spec.distance * scale, spec.bias);
    const a0 = ChicletLightLongitude + spec.angleFromKey - Math.PI / 2;
    const cosSpread = Math.cos((spec.spreadDeg * Math.PI) / 180);
    const target = spec.dark ? dark : light;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const index = y * size + x;
        const covered = band(Math.abs(distance[index] ?? reach));
        if (covered <= 0) {
          continue;
        }
        const phi = Math.atan2(y + 0.5 - center, x + 0.5 - center);
        const conic = Math.max(0, (Math.cos(phi - a0) - cosSpread) / (1 - cosSpread));
        const highlight = covered * conic;
        let accumulated = target[index] ?? 0;
        for (let remaining = spec.opacity; remaining > 0; remaining--) {
          accumulated = Math.min(1, accumulated + Math.min(1, remaining) * highlight);
        }
        target[index] = accumulated;
      }
    }
  }
  let count = 0;
  for (let i = 0; i < light.length; i++) {
    if ((light[i] ?? 0) > 0 || (dark[i] ?? 0) > 0) {
      count++;
    }
  }
  const indices = new Int32Array(count);
  const sparseLight = new Float32Array(count);
  const sparseDark = new Float32Array(count);
  let cursor = 0;
  for (let i = 0; i < light.length; i++) {
    const l = light[i] ?? 0;
    const d = dark[i] ?? 0;
    if (l > 0 || d > 0) {
      indices[cursor] = i;
      sparseLight[cursor] = l;
      sparseDark[cursor] = d;
      cursor++;
    }
  }
  const entry: ChicletAccumulators = { indices, light: sparseLight, dark: sparseDark };
  rememberEnclosure(ChicletCache, key, entry);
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

const SquircleKeepCache = new Map<number, SquircleKeep>();

/** The squircle mask multiplied by the inverse 1.2px edge feather, stored sparsely for pixels where keep < 1. */
function getSquircleKeep(size: number, mask: Float32Array): SquircleKeep {
  const known = SquircleKeepCache.get(size);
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
  rememberEnclosure(SquircleKeepCache, size, entry);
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
