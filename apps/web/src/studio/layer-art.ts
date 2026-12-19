// Measures source artwork for selection, hit testing, and snapping.

import {
  createBrowserRasterizer,
  decodeDataUrl,
  encodeBase64,
  ensureSvgDimensions,
  prepareVector,
  readImageSize,
} from '@icon-studio/core/browser';

import { getLayerBox, projectInk } from '#studio/canvas-geometry';
import type { ArtInk, ImageSize, LayerTransform, Point } from '#studio/canvas-geometry';
import { getFileExtension, lookupFile } from '#studio/state';
import type { FileContent } from '#studio/state';

const MaxCachedImages = 64;
/** Whole pixels and quarter units on common 16, 24 and 48 unit SVG grids land on pixel boundaries. */
const InkProbeSize = 192;
/** Pixels at or below this alpha (of 255) count as transparent margin, not ink. */
const InkAlphaThreshold = 8;
/** Caps the probe at three times the frame, sampling stroke up to one frame beyond each edge. */
const MaxProbeMargin = InkProbeSize;
const SvgMimeType = 'image/svg+xml';
const DataUrlMimeType = /^data:([^;,]*)/i;
const MimeTypes = new Map([
  ['svg', 'image/svg+xml'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
]);

/**
 * Image art a layer `src` or asset path names: a file of the recipe, or, as the resolver accepts them, inline SVG
 * markup or a `data:` URL.
 */
export interface ImageSource {
  /** Identifies the art: the file's content, or the inline `src` itself. */
  readonly key: FileContent;
  readonly mimeType: string;
  /** Where the bytes come from; read through `readSourceBytes`. */
  readonly origin: 'file' | 'inline' | 'data-url';
}

/** The art `src` names, or `undefined` when it names no file and is not inline art. */
export function resolveSource(files: ReadonlyMap<string, FileContent>, src: string): ImageSource | undefined {
  const content = lookupFile(files, src);
  if (content !== undefined) {
    const mimeType = typeof content === 'string' ? SvgMimeType : (MimeTypes.get(getFileExtension(src)) ?? '');
    return { key: content, mimeType, origin: 'file' };
  }
  if (src.trimStart().startsWith('<')) {
    return { key: src, mimeType: SvgMimeType, origin: 'inline' };
  }
  const dataUrlMatch = DataUrlMimeType.exec(src);
  if (dataUrlMatch) {
    return { key: src, mimeType: (dataUrlMatch[1] ?? '').toLowerCase(), origin: 'data-url' };
  }
  return undefined;
}

/** Normalize SVG dimensions for scene import, worker probes and thumbnails. */
export function readSourceBytes(source: ImageSource): Uint8Array {
  const raw = getRawBytes(source);
  if (source.mimeType !== SvgMimeType) {
    return typeof raw === 'string' ? new TextEncoder().encode(raw) : raw;
  }
  const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
  return new TextEncoder().encode(ensureSvgDimensions(text));
}

function getRawBytes(source: ImageSource): FileContent {
  if (source.origin === 'data-url' && typeof source.key === 'string') {
    return decodeDataUrl(source.key);
  }
  return source.key;
}

/** Decodes `source` bytes, returning `null` if an embedded data URL is malformed. */
function tryReadSourceBytes(source: ImageSource): Uint8Array | null {
  try {
    return readSourceBytes(source);
  } catch {
    return null;
  }
}

/** Boxes visible pixels in a `size` × `size` RGBA buffer; falls back to any nonzero alpha for faint overlays. */
export function measureInkBounds(rgba: Uint8ClampedArray, size: number): ArtInk {
  let strongMinX = size;
  let strongMinY = size;
  let strongMaxX = -1;
  let strongMaxY = -1;
  let anyMinX = size;
  let anyMinY = size;
  let anyMaxX = -1;
  let anyMaxY = -1;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const alpha = rgba[(y * size + x) * 4 + 3] ?? 0;
      if (alpha === 0) {
        continue;
      }
      anyMinX = Math.min(anyMinX, x);
      anyMaxX = Math.max(anyMaxX, x);
      anyMinY = Math.min(anyMinY, y);
      anyMaxY = Math.max(anyMaxY, y);
      if (alpha > InkAlphaThreshold) {
        strongMinX = Math.min(strongMinX, x);
        strongMaxX = Math.max(strongMaxX, x);
        strongMinY = Math.min(strongMinY, y);
        strongMaxY = Math.max(strongMaxY, y);
      }
    }
  }
  if (strongMaxX >= 0) {
    return {
      left: strongMinX / size,
      top: strongMinY / size,
      width: (strongMaxX + 1 - strongMinX) / size,
      height: (strongMaxY + 1 - strongMinY) / size,
    };
  }
  if (anyMaxX >= 0) {
    return {
      left: anyMinX / size,
      top: anyMinY / size,
      width: (anyMaxX + 1 - anyMinX) / size,
      height: (anyMaxY + 1 - anyMinY) / size,
    };
  }
  return 'empty';
}

/** The art's alpha, sampled once it loads. The original frame spans `InkProbeSize` pixels from `margin`. */
interface InkProbe {
  readonly alpha: Uint8Array;
  /** Pixels along each edge of the square sample. */
  readonly size: number;
  /** Pixels before the original frame, sampling stroke that overflows it. */
  readonly margin: number;
}

interface CachedImage {
  /** The drawn art, once prepared: for SVG, expanded by `padding` so overflowing stroke stays visible. */
  url?: string;
  /** Room added on each edge, as a fraction of the original frame's width or height. */
  padding: number;
  /** The visible part of the art, measured once it loads. */
  ink: ArtInk | null;
  probe?: InkProbe;
  outline?: ReadonlyArray<Point>;
}

/** Art ready to draw: SVG expanded to show stroke beyond its frame, raster as is. */
interface PreparedArt {
  readonly bytes: Uint8Array;
  readonly padding: number;
}

type ImageCachePainter = (svg: string, size: number) => Promise<{ readonly rgba: Uint8ClampedArray }>;

async function paintLocal(svg: string, size: number) {
  const { data } = await createBrowserRasterizer().rasterizeSvg(svg, size, size);
  return { rgba: data };
}

/**
 * Decoded layer images, keyed by file content, so an unchanged file decodes once. `onReady` fires when an image
 * finishes loading so the caller can update selection bounds.
 */
export class ImageCache {
  readonly #entries = new Map<FileContent, CachedImage>();
  readonly #sizes = new Map<FileContent, ImageSize>();
  readonly #failed = new Set<FileContent>();
  readonly #onReady: () => void;
  readonly #paint: ImageCachePainter;
  #generation = 0;

  constructor(onReady: () => void, paint: ImageCachePainter = paintLocal) {
    this.#paint = paint;
    this.#onReady = onReady;
  }

  /** The image for `source`, starting its load on first use; `null` if decoding failed. */
  get(source: ImageSource): CachedImage | null {
    if (this.#failed.has(source.key)) {
      return null;
    }
    const cached = this.#entries.get(source.key);
    if (cached) {
      // Re-insert so the map's order tracks recent use.
      this.#entries.delete(source.key);
      this.#entries.set(source.key, cached);
      return cached;
    }
    const bytes = tryReadSourceBytes(source);
    if (!bytes) {
      this.#recordFailure(source.key);
      return null;
    }
    const generation = this.#generation;
    const entry: CachedImage = { padding: 0, ink: null };
    const isCurrent = () => this.#generation === generation && this.#entries.get(source.key) === entry;
    const load = async () => {
      const art = source.mimeType === SvgMimeType ? await prepareSvg(bytes) : { bytes, padding: 0 };
      if (!isCurrent()) {
        return;
      }
      const margin = Math.min(Math.ceil(art.padding * InkProbeSize), MaxProbeMargin);
      const size = InkProbeSize + 2 * margin;
      const drawn = InkProbeSize * (1 + 2 * art.padding);
      const offset = margin - art.padding * InkProbeSize;
      const href = `data:${source.mimeType};base64,${encodeBase64(art.bytes)}`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><image x="${offset}" y="${offset}" width="${drawn}" height="${drawn}" preserveAspectRatio="none" href="${href}"/></svg>`;
      const { rgba } = await this.#paint(svg, size);
      if (!isCurrent()) {
        return;
      }
      entry.padding = art.padding;
      entry.ink = this.#measureInk(rgba, entry, size, margin);
      if (source.mimeType === SvgMimeType) {
        entry.url = URL.createObjectURL(new Blob([new Uint8Array(art.bytes)], { type: source.mimeType }));
      }
    };
    this.#entries.set(source.key, entry);
    this.#evict();
    void load().then(
      () => {
        if (isCurrent()) {
          this.#onReady();
        }
      },
      () => {
        if (isCurrent()) {
          // A worker restart or failed WASM fetch says nothing about the art itself.
          // Retry on the next edit, keeping the layer selectable until the probe succeeds.
          this.#entries.delete(source.key);
        }
      },
    );
    return entry;
  }

  /** The art's intrinsic size, as the core renderer measures it; 0 × 0 when unknown or malformed. Safe without a DOM. */
  measure(source: ImageSource): ImageSize {
    const cached = this.#sizes.get(source.key);
    if (cached) {
      return cached;
    }
    const bytes = tryReadSourceBytes(source);
    const size = bytes ? readImageSize(bytes, source.mimeType) : { width: 0, height: 0 };
    if (!bytes) {
      this.#recordFailure(source.key);
    }
    if (this.#sizes.size >= MaxCachedImages) {
      this.#sizes.clear();
    }
    this.#sizes.set(source.key, size);
    return size;
  }

  /**
   * The art's visible part as fractions of its frame once its image has loaded, `'empty'` for fully transparent or
   * malformed art, and `null` before it loads. Stroke beyond the frame gives values outside 0 to 1. Reads the cache
   * only, so it is safe without a DOM.
   */
  getInk(source: ImageSource): ArtInk | null {
    if (this.#failed.has(source.key)) {
      return 'empty';
    }
    return this.#entries.get(source.key)?.ink ?? null;
  }

  rotatedBounds(source: ImageSource, transform: LayerTransform) {
    const entry = this.#entries.get(source.key);
    if (!entry?.probe || !transform.rotation) {
      return;
    }
    const { probe } = entry;
    entry.outline ??= inkOutline(probe.alpha, probe.size).map(({ x, y }) => ({
      x: toFrame(x, probe),
      y: toFrame(y, probe),
    }));
    const frame = getLayerBox({ ...transform, rotation: 0 }, this.measure(source));
    return projectInk(entry.outline, frame, transform.rotation);
  }

  /** Fit the painted area inside a one-rem thumbnail without changing the layer's source coordinates. */
  thumbnailMask(source: ImageSource) {
    const entry = this.#entries.get(source.key);
    if (!entry?.ink || entry.ink === 'empty' || !entry.url || source.mimeType !== SvgMimeType) {
      return;
    }
    const { ink, url, padding } = entry;
    const { width, height } = this.measure(source);
    const extent = Math.max(ink.width * width, ink.height * height);
    if (!extent) {
      return;
    }
    const scale = 0.875 / extent;
    // The drawn art is the expanded SVG: place its frame where the original frame belongs.
    const x = 0.5 - (ink.left + ink.width / 2 + padding) * width * scale;
    const y = 0.5 - (ink.top + ink.height / 2 + padding) * height * scale;
    const span = 1 + 2 * padding;
    return `url("${url}") ${x}rem ${y}rem / ${width * span * scale}rem ${height * span * scale}rem no-repeat`;
  }

  /**
   * Reuse the ink probe so clicks pass through holes to the shape underneath. `x` and `y` are fractions of the
   * frame; points beyond it hit stroke that overflows the frame.
   */
  paints(source: ImageSource, x: number, y: number) {
    const probe = this.#entries.get(source.key)?.probe;
    if (!probe) {
      return true;
    }
    const { alpha, size, margin } = probe;
    const col = Math.floor(x * InkProbeSize) + margin;
    const row = Math.floor(y * InkProbeSize) + margin;
    for (let j = Math.max(0, row - 1); j <= Math.min(row + 1, size - 1); j++) {
      for (let i = Math.max(0, col - 1); i <= Math.min(col + 1, size - 1); i++) {
        if (alpha[j * size + i]) {
          return true;
        }
      }
    }
    return false;
  }

  dispose() {
    this.#generation += 1;
    for (const entry of this.#entries.values()) {
      revoke(entry);
    }
    this.#entries.clear();
    this.#sizes.clear();
    this.#failed.clear();
  }

  #measureInk(data: Uint8ClampedArray, entry: CachedImage, size: number, margin: number): ArtInk {
    const alpha = new Uint8Array(size * size);
    for (let i = 0; i < alpha.length; i++) {
      alpha[i] = data[i * 4 + 3] ?? 0;
    }
    const sample: InkProbe = { alpha, size, margin };
    entry.probe = sample;
    entry.outline = undefined;
    const ink = measureInkBounds(data, size);
    if (ink === 'empty') {
      return ink;
    }
    return {
      left: toFrame(ink.left, sample),
      top: toFrame(ink.top, sample),
      width: (ink.width * size) / InkProbeSize,
      height: (ink.height * size) / InkProbeSize,
    };
  }

  #recordFailure(key: FileContent) {
    if (this.#failed.size >= MaxCachedImages) {
      this.#failed.clear();
    }
    this.#failed.add(key);
  }

  #evict() {
    for (const [content, entry] of this.#entries) {
      if (this.#entries.size <= MaxCachedImages) {
        return;
      }
      revoke(entry);
      this.#entries.delete(content);
    }
  }
}

async function prepareSvg(bytes: Uint8Array): Promise<PreparedArt> {
  const { svg, padding } = await prepareVector(new TextDecoder().decode(bytes));
  return { bytes: new TextEncoder().encode(svg), padding };
}

/** Maps a fraction of the probe to a fraction of the original frame. */
function toFrame(value: number, probe: InkProbe) {
  return (value * probe.size - probe.margin) / InkProbeSize;
}

function revoke(entry: CachedImage) {
  if (entry.url) {
    URL.revokeObjectURL(entry.url);
  }
}

// The ends of each painted scanline contain all extrema under any rotation.
export function inkOutline(alpha: Uint8Array, size: number) {
  const points: Array<Point> = [];
  for (let row = 0; row < size; row++) {
    const line = alpha.subarray(row * size, (row + 1) * size);
    const left = line.findIndex((a) => a > InkAlphaThreshold);
    if (left < 0) {
      continue;
    }
    const right = line.findLastIndex((a) => a > InkAlphaThreshold) + 1;
    for (const x of [left / size, right / size]) {
      points.push({ x, y: row / size }, { x, y: (row + 1) / size });
    }
  }
  return points;
}
