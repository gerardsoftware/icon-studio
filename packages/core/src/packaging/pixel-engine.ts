// Portable PNG encoding, resizing and masks for the browser and Node. The default
// rasterizer loads OpenPencil and Skia on the first artwork request.

import type { DownsampleOptions, ImageEngine, Rasterizer, SvgRasterOptions } from '#image-engine';
import { encodeBase64 } from '#recipe/encoding';
import { ensureSvgNamespace, readSvgSize } from '#recipe/svg';
import { resizeRgba } from '#renderer/filter-kernels';
import { blurPlanes, createSurface, surfaceFromPixels, surfaceToPixels } from '#renderer/pixel-buffer';
import type { PixelBuffer, Surface } from '#renderer/pixel-buffer';
import { decodePng, encodePng } from './png.ts';
import type { PngEncodeOptions } from './png.ts';

// Vector art renders at this multiple of the output size before coverage averaging, so small sizes stay crisp.
const Supersample = 4;
const MaxRenderSize = 4096;
const MaxDecodedBytes = 4 * 1024 * 1024;
// The macOS app icon shadow: about 1% vertical offset, 1.2% blur, 30% black.
const ShadowOffset = 0.01;
const ShadowBlur = 0.012;
const ShadowOpacity = 0.3;
const MinimumBlurSigma = 0.3;
const LanczosLobes = 3;

interface PngCodec {
  readonly encode: (pixels: PixelBuffer, options: PngEncodeOptions) => Promise<Uint8Array>;
  readonly decode: (png: Uint8Array) => Promise<PixelBuffer>;
}

const PortableCodec: PngCodec = {
  encode: async (pixels, options) => encodePng(pixels.data, pixels.width, pixels.height, options),
  decode: async (png) => decodePng(png),
};

/** All hosts share the pixel operations. Only lossless PNG I/O depends on the host. */
export function createPixelImageEngine(rasterizer: Rasterizer, codec: PngCodec = PortableCodec): ImageEngine {
  // Only the current master needs to survive GC between async size requests.
  // A weak key releases its pixels when the source PNG leaves the session.
  let decoded: WeakMap<Uint8Array, PixelBuffer> | undefined;
  async function decodeMaster(png: Uint8Array) {
    const known = decoded?.get(png);
    if (known) {
      return known;
    }
    decoded = undefined;
    const pixels = await codec.decode(png);
    if (pixels.data.buffer.byteLength <= MaxDecodedBytes) {
      decoded = new WeakMap([[png, pixels]]);
    }
    return pixels;
  }

  return {
    rasterizeSvg: (svg, width, height) => rasterizer.rasterizeSvg(svg, width, height),
    measureImage: (bytes, mimeType) => rasterizer.measureImage(bytes, mimeType),

    encodeRender: async (pixels, size) => {
      if (pixels.width === size && pixels.height === size) {
        return codec.encode(pixels, {});
      }
      const reduced = resizePixels(pixels, size);
      return codec.encode(surfaceToPixels(reduced), {});
    },

    downsamplePng: async (master: Uint8Array, size: number, options: DownsampleOptions) => {
      const innerSize = Math.max(1, Math.round(size * (options.insetScale ?? 1)));
      const source = await decodeMaster(master);
      if (innerSize === size && source.width === size && source.height === size) {
        return codec.encode(source, options);
      }
      const inner = resizePixels(source, innerSize);
      return codec.encode(placeOnCanvas(inner, size, options.dropShadow === true), options);
    },

    renderSvgToPng: async (svg: string, size: number, options: SvgRasterOptions) => {
      const innerSize = Math.max(1, Math.round(size * (options.scale ?? 1)));
      const renderSize = Math.min(MaxRenderSize, innerSize * Supersample);
      const pixels = await rasterizer.rasterizeSvg(containSvg(svg, renderSize), renderSize, renderSize);
      const inner = resolveSamples(pixels, innerSize);
      return codec.encode(placeOnCanvas(inner, size, false), options);
    },

    applyCircleMask: async (png: Uint8Array, size: number) => {
      const pixels = await codec.decode(png);
      applyCircleMaskInPlace(pixels.data, size);
      return codec.encode(pixels, { alpha: 'preserve' });
    },
  };
}

/** Clips straight RGBA pixels in-place to an antialiased circle of diameter `size`. */
export function applyCircleMaskInPlace(data: Uint8ClampedArray, size: number) {
  const radius = size / 2;
  const inner = radius > 0.5 ? radius - 0.5 : 0;
  const innerSq = inner * inner;
  const outer = radius + 0.5;
  const outerSq = outer * outer;
  for (let y = 0; y < size; y++) {
    const dy = y + 0.5 - radius;
    const dySq = dy * dy;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const dx = x + 0.5 - radius;
      const distSq = dx * dx + dySq;
      if (distSq <= innerSq) {
        continue;
      }
      const alphaIndex = (row + x) * 4 + 3;
      if (distSq >= outerSq) {
        data[alphaIndex] = 0;
        continue;
      }
      const coverage = Math.min(1, Math.max(0, radius - Math.sqrt(distSq) + 0.5));
      data[alphaIndex] = Math.round((data[alphaIndex] ?? 0) * coverage);
    }
  }
}

/** Integrate each output pixel's coverage. Lanczos can leave translucent rings inside solid vector edges. */
function resolveSamples(pixels: PixelBuffer, size: number): Surface {
  const scale = pixels.width / size;
  if (!Number.isInteger(scale) || scale === 1) {
    return resizePixels(pixels, size);
  }
  const result = createSurface(size);
  const weight = 1 / (255 * scale * scale);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (let row = 0; row < scale; row++) {
        let index = ((y * scale + row) * pixels.width + x * scale) * 4;
        for (let col = 0; col < scale; col++, index += 4) {
          const alpha = pixels.data[index + 3] ?? 0;
          r += (pixels.data[index] ?? 0) * alpha;
          g += (pixels.data[index + 1] ?? 0) * alpha;
          b += (pixels.data[index + 2] ?? 0) * alpha;
          a += alpha;
        }
      }
      const offset = (y * size + x) * 4;
      result.data[offset] = (r * weight) / 255;
      result.data[offset + 1] = (g * weight) / 255;
      result.data[offset + 2] = (b * weight) / 255;
      result.data[offset + 3] = a * weight;
    }
  }
  return result;
}

/** Fit the longer side to the requested span for both launcher previews and exports. */
export function getContainedSvgSize(svg: string, size: number) {
  const natural = readSvgSize(svg);
  const fit = natural.width > 0 && natural.height > 0 ? size / Math.max(natural.width, natural.height) : 1;
  const width = natural.width > 0 ? natural.width * fit : size;
  const height = natural.height > 0 ? natural.height * fit : size;
  return { width, height };
}

function containSvg(svg: string, size: number) {
  const { width, height } = getContainedSvgSize(svg, size);
  const normalized = ensureSvgNamespace(svg);
  const href = `data:image/svg+xml;base64,${encodeBase64(new TextEncoder().encode(normalized))}`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<image x="${(size - width) / 2}" y="${(size - height) / 2}" width="${width}" height="${height}" ` +
    `preserveAspectRatio="none" href="${href}"/></svg>`
  );
}

/** Centers `inner` on a transparent `size` canvas, cropping oversized artwork and optionally adding a soft shadow. */
function placeOnCanvas(source: Surface, size: number, withShadow: boolean): PixelBuffer {
  if (source.width === size && source.height === size) {
    return surfaceToPixels(source);
  }
  const inner =
    source.width > size || source.height > size
      ? cropCenter(source, Math.min(source.width, size), Math.min(source.height, size))
      : source;
  const data = new Uint8ClampedArray(size * size * 4);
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
    // Black contributes only alpha behind premultiplied artwork. Keep that
    // blend in float precision, then pack directly into the transparent canvas
    // instead of allocating a second full-size float RGBA surface.
    for (let index = 0; index < shadow.length; index++) {
      data[index * 4 + 3] = Math.round((shadow[index] ?? 0) * 255);
    }
    for (let y = 0; y < inner.height; y++) {
      const row = (y + margin) * size + margin;
      for (let x = 0; x < inner.width; x++) {
        const i = (y * inner.width + x) * 4 + 3;
        const alpha = inner.data[i] ?? 0;
        inner.data[i] = alpha + (shadow[row + x] ?? 0) * (1 - alpha);
      }
    }
  }
  const pixels = surfaceToPixels(inner);
  for (let y = 0; y < inner.height; y++) {
    const start = y * inner.width * 4;
    data.set(pixels.data.subarray(start, start + inner.width * 4), ((y + margin) * size + margin) * 4);
  }
  return { width: size, height: size, data };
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

/** Separable Lanczos3 with premultiplied samples, widened when reducing to avoid aliasing. */
function resizePixels(pixels: PixelBuffer, size: number): Surface {
  if (pixels.width === size && pixels.height === size) {
    return surfaceFromPixels(pixels);
  }
  const horizontal = computeWeights(pixels.width, size);
  const vertical = pixels.width === pixels.height ? horizontal : computeWeights(pixels.height, size);
  const output = createSurface(size);
  resizeRgba(pixels, output, horizontal, vertical);
  return output;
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
