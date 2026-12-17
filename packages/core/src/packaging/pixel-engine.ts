// An `ImageEngine` in TypeScript: Lanczos3 resampling, insetting, the macOS drop shadow and circle masks run on
// premultiplied pixels, and PNGs go through the pure codec. Only SVG rasterization comes from outside, so the
// engine runs in browsers and workers with a canvas `Rasterizer`, and in Node with sharp's.

import type { DownsampleOptions, ImageEngine, Rasterizer, SvgRasterOptions } from '#image-engine';
import { encodeBase64 } from '#recipe/encoding';
import { ensureSvgNamespace, readSvgSize } from '#recipe/svg';
import { blurPlanes, clamp01, createSurface, surfaceFromPixels, surfaceToPixels } from '#renderer/pixel-buffer';
import type { PixelBuffer, Surface } from '#renderer/pixel-buffer';
import { decodePng, encodePng } from './png.ts';
import type { Rgb } from './types.ts';

// Vector art renders at this multiple of the output size before Lanczos reduction, so small sizes stay crisp.
const Supersample = 4;
const MaxRenderSize = 4096;
// The macOS app icon shadow: about 1% vertical offset, 1.2% blur, 30% black.
const ShadowOffset = 0.01;
const ShadowBlur = 0.012;
const ShadowOpacity = 0.3;
const MinimumBlurSigma = 0.3;
const LanczosLobes = 3;

/** Creates an engine that does every pixel operation in TypeScript and asks `rasterizer` only to draw SVG. */
export function createPixelImageEngine(rasterizer: Rasterizer): ImageEngine {
  // Packagers reduce the same master to many sizes, so each master decodes once.
  const masters = new WeakMap<Uint8Array, Surface>();
  const decodeMaster = (png: Uint8Array) => {
    const known = masters.get(png);
    if (known) {
      return known;
    }
    const surface = surfaceFromPixels(decodePng(png));
    masters.set(png, surface);
    return surface;
  };

  return {
    rasterizeSvg: (svg, width, height) => rasterizer.rasterizeSvg(svg, width, height),
    measureImage: (bytes, mimeType) => rasterizer.measureImage(bytes, mimeType),

    encodeRender: async (pixels, size) => {
      if (pixels.width === size && pixels.height === size) {
        return encodePng(pixels.data, size, size);
      }
      const reduced = resizeSurface(surfaceFromPixels(pixels), size, size);
      return encodePng(surfaceToPixels(reduced).data, size, size);
    },

    downsamplePng: async (master: Uint8Array, size: number, options: DownsampleOptions) => {
      const innerSize = Math.max(1, Math.round(size * (options.insetScale ?? 1)));
      const inner = resizeSurface(decodeMaster(master), innerSize, innerSize);
      const placed = innerSize === size ? inner : placeOnCanvas(inner, size, options.dropShadow === true);
      return encodeSurface(placed, options);
    },

    renderSvgToPng: async (svg: string, size: number, options: SvgRasterOptions) => {
      const innerSize = Math.max(1, Math.round(size * (options.scale ?? 1)));
      const renderSize = Math.min(MaxRenderSize, innerSize * Supersample);
      const pixels = await rasterizer.rasterizeSvg(containSvg(svg, renderSize), renderSize, renderSize);
      const inner = resizeSurface(surfaceFromPixels(pixels), innerSize, innerSize);
      const placed = innerSize === size ? inner : placeOnCanvas(inner, size, false);
      return encodeSurface(placed, options);
    },

    applyCircleMask: async (png: Uint8Array, size: number) => {
      const { data } = decodePng(png);
      const radius = size / 2;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          // Coverage falls off across the one pixel the circle's edge passes through.
          const distance = Math.hypot(x + 0.5 - radius, y + 0.5 - radius);
          const coverage = clamp01(radius - distance + 0.5);
          const alpha = (y * size + x) * 4 + 3;
          data[alpha] = Math.round((data[alpha] ?? 0) * coverage);
        }
      }
      return encodePng(data, size, size);
    },
  };
}

/** Wraps `svg` in a `size` × `size` canvas with the artwork contain-fitted and centered. */
function containSvg(svg: string, size: number) {
  const natural = readSvgSize(svg);
  const fit = natural.width > 0 && natural.height > 0 ? size / Math.max(natural.width, natural.height) : 1;
  const width = natural.width > 0 ? natural.width * fit : size;
  const height = natural.height > 0 ? natural.height * fit : size;
  const normalized = ensureSvgNamespace(svg);
  const href = `data:image/svg+xml;base64,${encodeBase64(new TextEncoder().encode(normalized))}`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<image x="${(size - width) / 2}" y="${(size - height) / 2}" width="${width}" height="${height}" ` +
    `preserveAspectRatio="none" href="${href}"/></svg>`
  );
}

function encodeSurface(
  surface: Surface,
  options: { readonly alpha: DownsampleOptions['alpha']; readonly background?: Rgb },
) {
  const pixels: PixelBuffer = surfaceToPixels(surface);
  return encodePng(pixels.data, surface.width, surface.height, {
    alpha: options.alpha,
    ...(options.background && { background: options.background }),
  });
}

/** Centers `inner` on a transparent `size` canvas, cropping oversized artwork and optionally adding a soft shadow. */
function placeOnCanvas(inner: Surface, size: number, withShadow: boolean): Surface {
  if (inner.width > size || inner.height > size) {
    return placeOnCanvas(
      cropCenter(inner, Math.min(inner.width, size), Math.min(inner.height, size)),
      size,
      withShadow,
    );
  }
  const canvas = createSurface(size);
  const margin = Math.floor((size - inner.width) / 2);
  if (withShadow) {
    const offset = Math.min(Math.round(size * ShadowOffset), size - inner.width - margin);
    const shadow = new Float32Array(size * size);
    for (let y = 0; y < inner.height; y++) {
      for (let x = 0; x < inner.width; x++) {
        shadow[(y + margin + offset) * size + x + margin] =
          (inner.data[(y * inner.width + x) * 4 + 3] ?? 0) * ShadowOpacity;
      }
    }
    blurPlanes(shadow, size, 1, Math.max(MinimumBlurSigma, size * ShadowBlur), { x0: 0, y0: 0, x1: size, y1: size });
    for (let index = 0; index < shadow.length; index++) {
      canvas.data[index * 4 + 3] = shadow[index] ?? 0;
    }
  }
  for (let y = 0; y < inner.height; y++) {
    for (let x = 0; x < inner.width; x++) {
      const source = (y * inner.width + x) * 4;
      const target = ((y + margin) * size + x + margin) * 4;
      const cover = 1 - (inner.data[source + 3] ?? 0);
      for (let channel = 0; channel < 4; channel++) {
        canvas.data[target + channel] =
          (inner.data[source + channel] ?? 0) + (canvas.data[target + channel] ?? 0) * cover;
      }
    }
  }
  return canvas;
}

function cropCenter(surface: Surface, width: number, height: number): Surface {
  const left = Math.floor((surface.width - width) / 2);
  const top = Math.floor((surface.height - height) / 2);
  const cropped = createSurface(width, height);
  for (let y = 0; y < height; y++) {
    const start = ((y + top) * surface.width + left) * 4;
    cropped.data.set(surface.data.subarray(start, start + width * 4), y * width * 4);
  }
  return cropped;
}

/** Resizes a premultiplied surface with a separable Lanczos3 filter, widened when reducing to avoid aliasing. */
export function resizeSurface(surface: Surface, width: number, height: number): Surface {
  if (surface.width === width && surface.height === height) {
    return surface;
  }
  const horizontal = createSurface(width, surface.height);
  resampleAxis(surface.data, horizontal.data, surface.width, width, surface.height, {
    sourceSample: 4,
    sourceLine: surface.width * 4,
    targetSample: 4,
    targetLine: width * 4,
  });
  const output = createSurface(width, height);
  resampleAxis(horizontal.data, output.data, surface.height, height, width, {
    sourceSample: width * 4,
    sourceLine: 4,
    targetSample: width * 4,
    targetLine: 4,
  });
  return output;
}

/** Distances, in floats, between neighboring samples of one line and between neighboring lines. */
interface AxisStrides {
  readonly sourceSample: number;
  readonly sourceLine: number;
  readonly targetSample: number;
  readonly targetLine: number;
}

/** Resamples `lines` independent lines of RGBA samples from `from` to `to` samples each. */
function resampleAxis(
  source: Float32Array,
  target: Float32Array,
  from: number,
  to: number,
  lines: number,
  strides: AxisStrides,
) {
  const { starts, counts, weights, taps } = computeWeights(from, to);
  for (let line = 0; line < lines; line++) {
    const sourceBase = line * strides.sourceLine;
    const targetBase = line * strides.targetLine;
    for (let index = 0; index < to; index++) {
      const start = starts[index] ?? 0;
      const count = counts[index] ?? 0;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let tap = 0; tap < count; tap++) {
        const weight = weights[index * taps + tap] ?? 0;
        const offset = sourceBase + (start + tap) * strides.sourceSample;
        r += (source[offset] ?? 0) * weight;
        g += (source[offset + 1] ?? 0) * weight;
        b += (source[offset + 2] ?? 0) * weight;
        a += (source[offset + 3] ?? 0) * weight;
      }
      const offset = targetBase + index * strides.targetSample;
      target[offset] = r;
      target[offset + 1] = g;
      target[offset + 2] = b;
      target[offset + 3] = a;
    }
  }
}

function computeWeights(from: number, to: number) {
  const scale = from / to;
  const filterScale = Math.max(1, scale);
  const support = LanczosLobes * filterScale;
  const taps = Math.ceil(support * 2) + 1;
  const starts = new Int32Array(to);
  const counts = new Int32Array(to);
  const weights = new Float32Array(to * taps);
  for (let index = 0; index < to; index++) {
    const center = (index + 0.5) * scale;
    const first = Math.max(0, Math.floor(center - support));
    const last = Math.min(from, Math.ceil(center + support));
    let total = 0;
    const count = Math.min(taps, last - first);
    for (let tap = 0; tap < count; tap++) {
      const weight = lanczos((first + tap + 0.5 - center) / filterScale);
      weights[index * taps + tap] = weight;
      total += weight;
    }
    for (let tap = 0; tap < count && total !== 0; tap++) {
      weights[index * taps + tap] = (weights[index * taps + tap] ?? 0) / total;
    }
    starts[index] = first;
    counts[index] = count;
  }
  return { starts, counts, weights, taps };
}

function lanczos(x: number) {
  if (x === 0) {
    return 1;
  }
  if (Math.abs(x) >= LanczosLobes) {
    return 0;
  }
  const angle = Math.PI * x;
  return (LanczosLobes * Math.sin(angle) * Math.sin(angle / LanczosLobes)) / (angle * angle);
}
