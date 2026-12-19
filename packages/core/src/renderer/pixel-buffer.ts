// Pixel operations for the glass renderer: surfaces, colors, blur and signed distance
// fields. Follows Liquid Composer 2.1.0 (`src/engine`), MIT License, Copyright (c) 2026 Eddu
// (see THIRD_PARTY_NOTICES.md). Pixel loops index typed arrays directly for speed.

import { blurChannels, filterWorkspace } from './filter-kernels.ts';

/** Straight (not premultiplied) 8-bit RGBA, row-major, y down. */
export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** Premultiplied RGBA from 0 to 1, row-major, y down. Every drawing operation works on surfaces. */
export interface Surface {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

/** Straight RGBA from 0 to 1. */
export type Rgba = readonly [number, number, number, number];

/** Integer pixel bounds: `x0`, `y0` inclusive and `x1`, `y1` exclusive. */
export interface PixelRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Where a drawn surface lands, in destination pixels. */
export interface Placement {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function createSurface(width: number, height: number = width): Surface {
  return { width, height, data: new Float32Array(width * height * 4) };
}

const ByteToFloat = Float32Array.from({ length: 256 }, (_, value) => value * (1 / 255));
const IsLittleEndian = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export function cloneSurface(surface: Surface): Surface {
  return { width: surface.width, height: surface.height, data: new Float32Array(surface.data) };
}

export function getFullRect(surface: Surface): PixelRect {
  return { x0: 0, y0: 0, x1: surface.width, y1: surface.height };
}

/** An optional destination must match the source dimensions and start transparent. */
export function surfaceFromPixels(
  pixels: PixelBuffer,
  surface: Surface = createSurface(pixels.width, pixels.height),
): Surface {
  const source = pixels.data;
  const target = surface.data;
  const len = Math.min(source.length, target.length);
  const inv255 = 1 / 255;
  for (let index = 0; index < len; index += 4) {
    const aByte = source[index + 3] ?? 0;
    if (aByte === 0) {
      continue;
    }
    if (aByte === 255) {
      target[index] = ByteToFloat[source[index] ?? 0] ?? 0;
      target[index + 1] = ByteToFloat[source[index + 1] ?? 0] ?? 0;
      target[index + 2] = ByteToFloat[source[index + 2] ?? 0] ?? 0;
      target[index + 3] = 1;
      continue;
    }
    const alpha = aByte * inv255;
    const scale = alpha * inv255;
    target[index] = (source[index] ?? 0) * scale;
    target[index + 1] = (source[index + 1] ?? 0) * scale;
    target[index + 2] = (source[index + 2] ?? 0) * scale;
    target[index + 3] = alpha;
  }
  return surface;
}

export function findSurfaceInk(surface: Surface): PixelRect {
  const { width, height, data } = surface;
  if (width <= 0 || height <= 0) {
    return { x0: 0, y0: 0, x1: 0, y1: 0 };
  }
  const rowStride = width * 4;
  let y0 = height;
  for (let y = 0; y < height; y++) {
    const start = y * rowStride + 3;
    const end = start + rowStride;
    for (let i = start; i < end; i += 4) {
      if ((data[i] ?? 0) > 0) {
        y0 = y;
        break;
      }
    }
    if (y0 < height) {
      break;
    }
  }
  if (y0 === height) {
    return { x0: 0, y0: 0, x1: 0, y1: 0 };
  }
  let y1 = y0 + 1;
  for (let y = height - 1; y > y0; y--) {
    const start = y * rowStride + 3;
    const end = start + rowStride;
    let found = false;
    for (let i = start; i < end; i += 4) {
      if ((data[i] ?? 0) > 0) {
        found = true;
        break;
      }
    }
    if (found) {
      y1 = y + 1;
      break;
    }
  }
  let x0 = width;
  let x1 = 0;
  for (let y = y0; y < y1; y++) {
    const rowAlpha = y * rowStride + 3;
    for (let x = 0; x < x0; x++) {
      if ((data[rowAlpha + x * 4] ?? 0) > 0) {
        x0 = x;
        break;
      }
    }
    for (let x = width - 1; x >= x1; x--) {
      if ((data[rowAlpha + x * 4] ?? 0) > 0) {
        x1 = x + 1;
        break;
      }
    }
    if (x0 === 0 && x1 === width) {
      break;
    }
  }
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };
}

export function surfaceToPixels(surface: Surface): PixelBuffer {
  const source = surface.data;
  const len = source.length;
  const data = new Uint8ClampedArray(len);
  const pixels = len >>> 2;
  if (IsLittleEndian) {
    const out32 = new Uint32Array(data.buffer);
    for (let p = 0, index = 0; p < pixels; p++, index += 4) {
      const alpha = source[index + 3] ?? 0;
      if (!(alpha > 0)) {
        continue;
      }
      if (alpha >= 1) {
        const r = source[index] ?? 0;
        const g = source[index + 1] ?? 0;
        const b = source[index + 2] ?? 0;
        const ri = r <= 0 ? 0 : r >= 1 ? 255 : (r * 255 + 0.5) | 0;
        const gi = g <= 0 ? 0 : g >= 1 ? 255 : (g * 255 + 0.5) | 0;
        const bi = b <= 0 ? 0 : b >= 1 ? 255 : (b * 255 + 0.5) | 0;
        out32[p] = ri | (gi << 8) | (bi << 16) | (255 << 24);
        continue;
      }
      const r = (source[index] ?? 0) / alpha;
      const g = (source[index + 1] ?? 0) / alpha;
      const b = (source[index + 2] ?? 0) / alpha;
      const ri = r <= 0 ? 0 : r >= 1 ? 255 : Math.round(r * 255);
      const gi = g <= 0 ? 0 : g >= 1 ? 255 : Math.round(g * 255);
      const bi = b <= 0 ? 0 : b >= 1 ? 255 : Math.round(b * 255);
      const ai = (alpha * 255 + 0.5) | 0;
      out32[p] = ri | (gi << 8) | (bi << 16) | (ai << 24);
    }
    return { width: surface.width, height: surface.height, data };
  }
  for (let index = 0; index < len; index += 4) {
    const alpha = clamp01(source[index + 3] ?? 0);
    if (alpha <= 0) {
      continue;
    }
    data[index] = Math.round(clamp01((source[index] ?? 0) / alpha) * 255);
    data[index + 1] = Math.round(clamp01((source[index + 1] ?? 0) / alpha) * 255);
    data[index + 2] = Math.round(clamp01((source[index + 2] ?? 0) / alpha) * 255);
    data[index + 3] = Math.round(alpha * 255);
  }
  return { width: surface.width, height: surface.height, data };
}

export function clamp01(value: number) {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

// ── Colors ──

/** Rec. 709 luma weights, as Liquid Composer uses them everywhere. */
export const Luma = { red: 0.2126, green: 0.7152, blue: 0.0722 } as const;

export function getLuma(red: number, green: number, blue: number) {
  return Luma.red * red + Luma.green * green + Luma.blue * blue;
}

/** HSL lightness of a color from 0 to 1. */
export function getHslLightness(red: number, green: number, blue: number) {
  return (Math.max(red, green, blue) + Math.min(red, green, blue)) / 2;
}

const HexColor = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const HslColor = /^hsla?\(\s*([-\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:[\s,/]+([\d.]+)(%?))?\s*\)$/i;

/** Parses the CSS colors Liquid Composer writes: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` and `hsl()`. */
export function parseColor(css: string): Rgba {
  const value = css.trim();
  const hex = HexColor.exec(value)?.[1];
  if (hex !== undefined) {
    const digits = hex.length <= 4 ? hex.replaceAll(/./g, '$&$&') : hex;
    const channel = (offset: number) => Number.parseInt(digits.slice(offset, offset + 2), 16) / 255;
    return [channel(0), channel(2), channel(4), digits.length === 8 ? channel(6) : 1];
  }
  const hsl = HslColor.exec(value);
  if (hsl) {
    const [, hue = '0', saturation = '0', lightness = '0', alpha, percent] = hsl;
    const [red, green, blue] = hslToRgb(Number(hue), Number(saturation) / 100, Number(lightness) / 100);
    const opacity = alpha === undefined ? 1 : Number(alpha) / (percent ? 100 : 1);
    return [red, green, blue, clamp01(opacity)];
  }
  throw new Error(`Unsupported color "${css}"`);
}

function hslToRgb(hue: number, saturation: number, lightness: number): readonly [number, number, number] {
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12;
    return lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

/**
 * Draws `source` into a zero-initialized `width` × `height` surface at `placement`, scaled with bilinear filtering like
 * Canvas 2D `drawImage`. Pixels outside the source are transparent.
 */
export function placeSurface(
  source: Surface,
  width: number,
  height: number,
  placement: Placement,
  ink?: PixelRect,
  target: Surface = createSurface(width, height),
): Surface {
  const srcWidth = source.width;
  const srcHeight = source.height;
  const srcData = source.data;
  const dstData = target.data;
  const scaleX = srcWidth / placement.width;
  const scaleY = srcHeight / placement.height;
  if (ink && (ink.x1 <= ink.x0 || ink.y1 <= ink.y0)) {
    return target;
  }
  // Bilinear sampling can include a neighboring texel just outside the ink.
  const leftEdge = ink ? placement.x + (ink.x0 - 1) / scaleX : placement.x;
  const topEdge = ink ? placement.y + (ink.y0 - 1) / scaleY : placement.y;
  const rightEdge = ink ? placement.x + (ink.x1 + 1) / scaleX : placement.x + placement.width;
  const bottomEdge = ink ? placement.y + (ink.y1 + 1) / scaleY : placement.y + placement.height;
  const x0 = Math.max(0, Math.floor(placement.x), Math.floor(leftEdge));
  const y0 = Math.max(0, Math.floor(placement.y), Math.floor(topEdge));
  const x1 = Math.min(width, Math.ceil(placement.x + placement.width), Math.ceil(rightEdge));
  const y1 = Math.min(height, Math.ceil(placement.y + placement.height), Math.ceil(bottomEdge));
  if (x1 <= x0 || y1 <= y0 || srcWidth <= 0 || srcHeight <= 0) {
    return target;
  }

  const alignedX = srcWidth === placement.width && Number.isInteger(placement.x);
  const alignedY = srcHeight === placement.height && Number.isInteger(placement.y);
  if (alignedX && alignedY) {
    const cx0 = Math.max(x0, placement.x);
    const cx1 = Math.min(x1, placement.x + srcWidth);
    const cy0 = Math.max(y0, placement.y);
    const cy1 = Math.min(y1, placement.y + srcHeight);
    if (cx1 <= cx0 || cy1 <= cy0) {
      return target;
    }
    const rowFloats = (cx1 - cx0) * 4;
    const srcX = (cx0 - placement.x) * 4;
    const dstX = cx0 * 4;
    const srcStride = srcWidth * 4;
    const dstStride = width * 4;
    for (let y = cy0; y < cy1; y++) {
      const srcOffset = (y - placement.y) * srcStride + srcX;
      dstData.set(srcData.subarray(srcOffset, srcOffset + rowFloats), y * dstStride + dstX);
    }
    return target;
  }

  const vertical = computeTaps(y0, y1, placement.y, scaleY, srcHeight, srcWidth * 4, VerticalTapScratch);
  const vFirst = vertical.first;
  const vSecond = vertical.second;
  const vLeft = vertical.left;
  const vRight = vertical.right;
  const spanY = y1 - y0;

  if (alignedX) {
    const cx0 = Math.max(x0, placement.x);
    const cx1 = Math.min(x1, placement.x + srcWidth);
    if (cx1 <= cx0) {
      return target;
    }
    const rowFloats = (cx1 - cx0) * 4;
    const srcX = (cx0 - placement.x) * 4;
    const dstX = cx0 * 4;
    const dstStride = width * 4;
    for (let y = 0; y < spanY; y++) {
      const wy0 = vLeft[y] ?? 0;
      const wy1 = vRight[y] ?? 0;
      if (wy0 === 0 && wy1 === 0) {
        continue;
      }
      const dstStart = (y + y0) * dstStride + dstX;
      const top = (vFirst[y] ?? 0) + srcX;
      const bottom = (vSecond[y] ?? 0) + srcX;
      if (wy1 === 0) {
        if (wy0 === 1) {
          dstData.set(srcData.subarray(top, top + rowFloats), dstStart);
        } else {
          for (let i = 0; i < rowFloats; i++) {
            dstData[dstStart + i] = (srcData[top + i] ?? 0) * wy0;
          }
        }
      } else if (wy0 === 0) {
        if (wy1 === 1) {
          dstData.set(srcData.subarray(bottom, bottom + rowFloats), dstStart);
        } else {
          for (let i = 0; i < rowFloats; i++) {
            dstData[dstStart + i] = (srcData[bottom + i] ?? 0) * wy1;
          }
        }
      } else {
        for (let i = 0; i < rowFloats; i++) {
          dstData[dstStart + i] = (srcData[top + i] ?? 0) * wy0 + (srcData[bottom + i] ?? 0) * wy1;
        }
      }
    }
    return target;
  }

  const horizontal = computeTaps(x0, x1, placement.x, scaleX, srcWidth, 4, HorizontalTapScratch);
  const hFirst = horizontal.first;
  const hSecond = horizontal.second;
  const hLeft = horizontal.left;
  const hRight = horizontal.right;
  const spanX = x1 - x0;
  const dstStride = width * 4;

  for (let y = 0; y < spanY; y++) {
    const wy0 = vLeft[y] ?? 0;
    const wy1 = vRight[y] ?? 0;
    if (wy0 === 0 && wy1 === 0) {
      continue;
    }
    const top = vFirst[y] ?? 0;
    const bottom = vSecond[y] ?? 0;
    let dstIdx = (y + y0) * dstStride + x0 * 4;
    if (wy1 === 0) {
      for (let x = 0; x < spanX; x++, dstIdx += 4) {
        const w0 = (hLeft[x] ?? 0) * wy0;
        const w1 = (hRight[x] ?? 0) * wy0;
        const i0 = top + (hFirst[x] ?? 0);
        const i1 = top + (hSecond[x] ?? 0);
        dstData[dstIdx] = (srcData[i0] ?? 0) * w0 + (srcData[i1] ?? 0) * w1;
        dstData[dstIdx + 1] = (srcData[i0 + 1] ?? 0) * w0 + (srcData[i1 + 1] ?? 0) * w1;
        dstData[dstIdx + 2] = (srcData[i0 + 2] ?? 0) * w0 + (srcData[i1 + 2] ?? 0) * w1;
        dstData[dstIdx + 3] = (srcData[i0 + 3] ?? 0) * w0 + (srcData[i1 + 3] ?? 0) * w1;
      }
    } else if (wy0 === 0) {
      for (let x = 0; x < spanX; x++, dstIdx += 4) {
        const w0 = (hLeft[x] ?? 0) * wy1;
        const w1 = (hRight[x] ?? 0) * wy1;
        const i0 = bottom + (hFirst[x] ?? 0);
        const i1 = bottom + (hSecond[x] ?? 0);
        dstData[dstIdx] = (srcData[i0] ?? 0) * w0 + (srcData[i1] ?? 0) * w1;
        dstData[dstIdx + 1] = (srcData[i0 + 1] ?? 0) * w0 + (srcData[i1 + 1] ?? 0) * w1;
        dstData[dstIdx + 2] = (srcData[i0 + 2] ?? 0) * w0 + (srcData[i1 + 2] ?? 0) * w1;
        dstData[dstIdx + 3] = (srcData[i0 + 3] ?? 0) * w0 + (srcData[i1 + 3] ?? 0) * w1;
      }
    } else {
      for (let x = 0; x < spanX; x++, dstIdx += 4) {
        const wx0 = hLeft[x] ?? 0;
        const wx1 = hRight[x] ?? 0;
        const w00 = wx0 * wy0;
        const w01 = wx1 * wy0;
        const w10 = wx0 * wy1;
        const w11 = wx1 * wy1;
        const left = hFirst[x] ?? 0;
        const right = hSecond[x] ?? 0;
        const i00 = top + left;
        const i01 = top + right;
        const i10 = bottom + left;
        const i11 = bottom + right;
        dstData[dstIdx] =
          (srcData[i00] ?? 0) * w00 + (srcData[i01] ?? 0) * w01 + (srcData[i10] ?? 0) * w10 + (srcData[i11] ?? 0) * w11;
        dstData[dstIdx + 1] =
          (srcData[i00 + 1] ?? 0) * w00 +
          (srcData[i01 + 1] ?? 0) * w01 +
          (srcData[i10 + 1] ?? 0) * w10 +
          (srcData[i11 + 1] ?? 0) * w11;
        dstData[dstIdx + 2] =
          (srcData[i00 + 2] ?? 0) * w00 +
          (srcData[i01 + 2] ?? 0) * w01 +
          (srcData[i10 + 2] ?? 0) * w10 +
          (srcData[i11 + 2] ?? 0) * w11;
        dstData[dstIdx + 3] =
          (srcData[i00 + 3] ?? 0) * w00 +
          (srcData[i01 + 3] ?? 0) * w01 +
          (srcData[i10 + 3] ?? 0) * w10 +
          (srcData[i11 + 3] ?? 0) * w11;
      }
    }
  }
  return target;
}

/** Bilinearly places ONLY the alpha channel of `source` into a `width` × `height` plane. */
export function placeAlphaFromSurface(
  source: Surface,
  width: number,
  height: number,
  placement: Placement,
  target = new Float32Array(width * height),
): Float32Array {
  const rect = {
    x0: Math.max(0, Math.floor(placement.x)),
    y0: Math.max(0, Math.floor(placement.y)),
    x1: Math.min(width, Math.ceil(placement.x + placement.width)),
    y1: Math.min(height, Math.ceil(placement.y + placement.height)),
  };
  placeAlpha(source.data, source.width, source.height, 4, target, width, 1, placement, rect);
  return target;
}

export interface PlacedAlphaSurface {
  readonly surface: Surface;
  readonly rect: PixelRect;
}

/**
 * Bilinearly places an alpha-only plane into a zero-initialized black `width` × `height` surface, restricting work to
 * `srcRect` (the non-zero bounds of `plane`) and returning the destination `rect`.
 */
export function placeAlphaToSurface(
  plane: Float32Array,
  srcSide: number,
  width: number,
  height: number,
  placement: Placement,
  srcRect: PixelRect,
  target: Surface = createSurface(width, height),
): PlacedAlphaSurface {
  if (srcRect.x1 <= srcRect.x0 || srcRect.y1 <= srcRect.y0) {
    return { surface: target, rect: { x0: 0, y0: 0, x1: 0, y1: 0 } };
  }
  const invScaleX = placement.width / srcSide;
  const invScaleY = placement.height / srcSide;
  const x0 = Math.max(0, Math.floor(placement.x + (srcRect.x0 - 1) * invScaleX));
  const y0 = Math.max(0, Math.floor(placement.y + (srcRect.y0 - 1) * invScaleY));
  const x1 = Math.min(width, Math.ceil(placement.x + (srcRect.x1 + 1) * invScaleX));
  const y1 = Math.min(height, Math.ceil(placement.y + (srcRect.y1 + 1) * invScaleY));
  const rect = { x0, y0, x1, y1 };
  placeAlpha(plane, srcSide, srcSide, 1, target.data, width, 4, placement, rect);
  return { surface: target, rect };
}

interface TapScratch {
  first: Int32Array;
  second: Int32Array;
  left: Float64Array;
  right: Float64Array;
}

const MaxTapScratchLength = 4096;
const HorizontalTapScratch: TapScratch = {
  first: new Int32Array(0),
  second: new Int32Array(0),
  left: new Float64Array(0),
  right: new Float64Array(0),
};
const VerticalTapScratch: TapScratch = {
  first: new Int32Array(0),
  second: new Int32Array(0),
  left: new Float64Array(0),
  right: new Float64Array(0),
};

// Precompute the two taps per axis. Out-of-bounds taps have zero weight
// and point to a valid texel so the inner loop needs no edge checks.
function computeTaps(
  start: number,
  end: number,
  origin: number,
  scale: number,
  size: number,
  stride: number,
  scratch: TapScratch,
): TapScratch {
  const count = end - start;
  let first: Int32Array;
  let second: Int32Array;
  let left: Float64Array;
  let right: Float64Array;
  if (count <= MaxTapScratchLength) {
    if (scratch.first.length < count) {
      scratch.first = new Int32Array(count);
      scratch.second = new Int32Array(count);
      scratch.left = new Float64Array(count);
      scratch.right = new Float64Array(count);
    }
    first = scratch.first;
    second = scratch.second;
    left = scratch.left;
    right = scratch.right;
  } else {
    first = new Int32Array(count);
    second = new Int32Array(count);
    left = new Float64Array(count);
    right = new Float64Array(count);
  }
  for (let i = 0; i < count; i++) {
    const pos = (start + i + 0.5 - origin) * scale - 0.5;
    const base = Math.floor(pos);
    const fraction = pos - base;
    if (base >= 0 && base < size) {
      first[i] = base * stride;
      left[i] = 1 - fraction;
    } else {
      first[i] = 0;
      left[i] = 0;
    }
    if (base + 1 >= 0 && base + 1 < size) {
      second[i] = (base + 1) * stride;
      right[i] = fraction;
    } else {
      second[i] = 0;
      right[i] = 0;
    }
  }
  return { first, second, left, right };
}

function sampleAlpha2xBorder(
  source: Float32Array,
  srcWidth: number,
  srcHeight: number,
  srcRowStride: number,
  ox: number,
  oy: number,
  bx: number,
  by: number,
): number {
  const sx = bx * 2 - ox;
  const sy = by * 2 - oy;
  let sum = 0;
  if (sy >= 0 && sy < srcHeight) {
    const row = sy * srcRowStride + 3;
    if (sx >= 0 && sx < srcWidth) {
      sum += source[row + sx * 4] ?? 0;
    }
    if (sx + 1 >= 0 && sx + 1 < srcWidth) {
      sum += source[row + (sx + 1) * 4] ?? 0;
    }
  }
  if (sy + 1 >= 0 && sy + 1 < srcHeight) {
    const row = (sy + 1) * srcRowStride + 3;
    if (sx >= 0 && sx < srcWidth) {
      sum += source[row + sx * 4] ?? 0;
    }
    if (sx + 1 >= 0 && sx + 1 < srcWidth) {
      sum += source[row + (sx + 1) * 4] ?? 0;
    }
  }
  return sum * 0.25;
}

function placeAlphaDownsample2x(
  source: Float32Array,
  srcWidth: number,
  srcHeight: number,
  target: Float32Array,
  width: number,
  placement: Placement,
  rect: PixelRect,
) {
  const { x0, y0, x1, y1 } = rect;
  const ox = placement.x * 2;
  const oy = placement.y * 2;
  const ix0 = Math.max(x0, Math.ceil(ox / 2));
  const ix1 = Math.min(x1, Math.floor((ox + srcWidth - 2) / 2) + 1);
  const iy0 = Math.max(y0, Math.ceil(oy / 2));
  const iy1 = Math.min(y1, Math.floor((oy + srcHeight - 2) / 2) + 1);
  const srcRowStride = srcWidth * 4;
  const topEnd = Math.min(iy0, y1);
  for (let y = y0; y < topEnd; y++) {
    const rowDst = y * width;
    for (let x = x0; x < x1; x++) {
      target[rowDst + x] = sampleAlpha2xBorder(source, srcWidth, srcHeight, srcRowStride, ox, oy, x, y);
    }
  }
  const leftEnd = Math.min(ix0, x1);
  const rightStart = Math.max(ix1, x0);
  for (let y = iy0; y < iy1; y++) {
    const rowDst = y * width;
    for (let x = x0; x < leftEnd; x++) {
      target[rowDst + x] = sampleAlpha2xBorder(source, srcWidth, srcHeight, srcRowStride, ox, oy, x, y);
    }
    if (ix1 > ix0) {
      const sy = y * 2 - oy;
      let top = (sy * srcWidth + (ix0 * 2 - ox)) * 4 + 3;
      let bottom = top + srcRowStride;
      let dst = rowDst + ix0;
      for (let x = ix0; x < ix1; x++, top += 8, bottom += 8) {
        target[dst++] =
          ((source[top] ?? 0) + (source[top + 4] ?? 0) + (source[bottom] ?? 0) + (source[bottom + 4] ?? 0)) * 0.25;
      }
    }
    for (let x = rightStart; x < x1; x++) {
      target[rowDst + x] = sampleAlpha2xBorder(source, srcWidth, srcHeight, srcRowStride, ox, oy, x, y);
    }
  }
  const bottomStart = Math.max(iy1, y0);
  for (let y = bottomStart; y < y1; y++) {
    const rowDst = y * width;
    for (let x = x0; x < x1; x++) {
      target[rowDst + x] = sampleAlpha2xBorder(source, srcWidth, srcHeight, srcRowStride, ox, oy, x, y);
    }
  }
}

function placeAlphaAligned(
  source: Float32Array,
  srcWidth: number,
  srcChannels: 1 | 4,
  target: Float32Array,
  width: number,
  channels: 1 | 4,
  placement: Placement,
  rect: PixelRect,
  vertical: TapScratch,
) {
  const { x0, y0, x1, y1 } = rect;
  const start = Math.max(x0, placement.x);
  const end = Math.min(x1, placement.x + srcWidth);
  if (end <= start) {
    return;
  }
  const spanY = y1 - y0;
  const vFirst = vertical.first;
  const vSecond = vertical.second;
  const vLeft = vertical.left;
  const vRight = vertical.right;
  const alphaOffset = srcChannels - 1;
  const srcStart = (start - placement.x) * srcChannels;
  if (channels === 1) {
    for (let y = 0; y < spanY; y++) {
      const wy0 = vLeft[y] ?? 0;
      const wy1 = vRight[y] ?? 0;
      if (wy0 === 0 && wy1 === 0) {
        continue;
      }
      const top = (vFirst[y] ?? 0) + alphaOffset;
      const bottom = (vSecond[y] ?? 0) + alphaOffset;
      let dst = (y + y0) * width + start;
      if (wy1 === 0 && wy0 === 1) {
        if (srcChannels === 4) {
          const sEnd = top + srcStart + (end - start) * 4;
          for (let s = top + srcStart; s < sEnd; s += 4) {
            target[dst++] = source[s] ?? 0;
          }
        } else {
          target.set(source.subarray(top + srcStart, top + srcStart + (end - start)), dst);
        }
      } else if (wy1 === 0) {
        let src = srcStart;
        for (let x = start; x < end; x++, src += srcChannels) {
          target[dst++] = (source[top + src] ?? 0) * wy0;
        }
      } else if (wy0 === 0) {
        let src = srcStart;
        for (let x = start; x < end; x++, src += srcChannels) {
          target[dst++] = (source[bottom + src] ?? 0) * wy1;
        }
      } else {
        let src = srcStart;
        for (let x = start; x < end; x++, src += srcChannels) {
          target[dst++] = (source[top + src] ?? 0) * wy0 + (source[bottom + src] ?? 0) * wy1;
        }
      }
    }
    return;
  }
  for (let y = 0; y < spanY; y++) {
    const wy0 = vLeft[y] ?? 0;
    const wy1 = vRight[y] ?? 0;
    if (wy0 === 0 && wy1 === 0) {
      continue;
    }
    const top = (vFirst[y] ?? 0) + alphaOffset;
    const bottom = (vSecond[y] ?? 0) + alphaOffset;
    let dst = ((y + y0) * width + start) * 4 + 3;
    let src = srcStart;
    if (wy1 === 0) {
      for (let x = start; x < end; x++, src += srcChannels, dst += 4) {
        const alpha = (source[top + src] ?? 0) * wy0;
        if (alpha > 0) {
          target[dst] = alpha;
        }
      }
    } else if (wy0 === 0) {
      for (let x = start; x < end; x++, src += srcChannels, dst += 4) {
        const alpha = (source[bottom + src] ?? 0) * wy1;
        if (alpha > 0) {
          target[dst] = alpha;
        }
      }
    } else {
      for (let x = start; x < end; x++, src += srcChannels, dst += 4) {
        const alpha = (source[top + src] ?? 0) * wy0 + (source[bottom + src] ?? 0) * wy1;
        if (alpha > 0) {
          target[dst] = alpha;
        }
      }
    }
  }
}

function placeAlpha(
  source: Float32Array,
  srcWidth: number,
  srcHeight: number,
  srcChannels: 1 | 4,
  target: Float32Array,
  width: number,
  channels: 1 | 4,
  placement: Placement,
  rect: PixelRect,
) {
  const { x0, y0, x1, y1 } = rect;
  if (x1 <= x0 || y1 <= y0 || srcWidth <= 0 || srcHeight <= 0) {
    return;
  }
  const scaleX = srcWidth / placement.width;
  const scaleY = srcHeight / placement.height;

  // Exact 2x box-center downsample (1024 -> 512 shadow work plane).
  if (
    srcChannels === 4 &&
    channels === 1 &&
    scaleX === 2 &&
    scaleY === 2 &&
    Number.isInteger(placement.x * 2) &&
    Number.isInteger(placement.y * 2)
  ) {
    placeAlphaDownsample2x(source, srcWidth, srcHeight, target, width, placement, rect);
    return;
  }

  const vertical = computeTaps(y0, y1, placement.y, scaleY, srcHeight, srcWidth * srcChannels, VerticalTapScratch);
  if (srcWidth === placement.width && Number.isInteger(placement.x)) {
    placeAlphaAligned(source, srcWidth, srcChannels, target, width, channels, placement, rect, vertical);
    return;
  }

  const horizontal = computeTaps(x0, x1, placement.x, scaleX, srcWidth, srcChannels, HorizontalTapScratch);
  const hFirst = horizontal.first;
  const hSecond = horizontal.second;
  const hLeft = horizontal.left;
  const hRight = horizontal.right;
  const vFirst = vertical.first;
  const vSecond = vertical.second;
  const vLeft = vertical.left;
  const vRight = vertical.right;
  const spanX = x1 - x0;
  const spanY = y1 - y0;
  const alphaOffset = srcChannels - 1;

  if (channels === 1) {
    for (let y = 0; y < spanY; y++) {
      const wy0 = vLeft[y] ?? 0;
      const wy1 = vRight[y] ?? 0;
      if (wy0 === 0 && wy1 === 0) {
        continue;
      }
      const top = (vFirst[y] ?? 0) + alphaOffset;
      const bottom = (vSecond[y] ?? 0) + alphaOffset;
      let dst = (y + y0) * width + x0;
      if (wy1 === 0) {
        for (let x = 0; x < spanX; x++) {
          target[dst++] =
            ((source[top + (hFirst[x] ?? 0)] ?? 0) * (hLeft[x] ?? 0) +
              (source[top + (hSecond[x] ?? 0)] ?? 0) * (hRight[x] ?? 0)) *
            wy0;
        }
      } else if (wy0 === 0) {
        for (let x = 0; x < spanX; x++) {
          target[dst++] =
            ((source[bottom + (hFirst[x] ?? 0)] ?? 0) * (hLeft[x] ?? 0) +
              (source[bottom + (hSecond[x] ?? 0)] ?? 0) * (hRight[x] ?? 0)) *
            wy1;
        }
      } else {
        for (let x = 0; x < spanX; x++) {
          const left = hFirst[x] ?? 0;
          const right = hSecond[x] ?? 0;
          const wx0 = hLeft[x] ?? 0;
          const wx1 = hRight[x] ?? 0;
          target[dst++] =
            ((source[top + left] ?? 0) * wx0 + (source[top + right] ?? 0) * wx1) * wy0 +
            ((source[bottom + left] ?? 0) * wx0 + (source[bottom + right] ?? 0) * wx1) * wy1;
        }
      }
    }
  } else {
    for (let y = 0; y < spanY; y++) {
      const wy0 = vLeft[y] ?? 0;
      const wy1 = vRight[y] ?? 0;
      if (wy0 === 0 && wy1 === 0) {
        continue;
      }
      const top = (vFirst[y] ?? 0) + alphaOffset;
      const bottom = (vSecond[y] ?? 0) + alphaOffset;
      let dst = ((y + y0) * width + x0) * 4 + 3;
      if (wy1 === 0) {
        for (let x = 0; x < spanX; x++, dst += 4) {
          const alpha =
            ((source[top + (hFirst[x] ?? 0)] ?? 0) * (hLeft[x] ?? 0) +
              (source[top + (hSecond[x] ?? 0)] ?? 0) * (hRight[x] ?? 0)) *
            wy0;
          if (alpha > 0) {
            target[dst] = alpha;
          }
        }
      } else if (wy0 === 0) {
        for (let x = 0; x < spanX; x++, dst += 4) {
          const alpha =
            ((source[bottom + (hFirst[x] ?? 0)] ?? 0) * (hLeft[x] ?? 0) +
              (source[bottom + (hSecond[x] ?? 0)] ?? 0) * (hRight[x] ?? 0)) *
            wy1;
          if (alpha > 0) {
            target[dst] = alpha;
          }
        }
      } else {
        for (let x = 0; x < spanX; x++, dst += 4) {
          const left = hFirst[x] ?? 0;
          const right = hSecond[x] ?? 0;
          const wx0 = hLeft[x] ?? 0;
          const wx1 = hRight[x] ?? 0;
          const alpha =
            ((source[top + left] ?? 0) * wx0 + (source[top + right] ?? 0) * wx1) * wy0 +
            ((source[bottom + left] ?? 0) * wx0 + (source[bottom + right] ?? 0) * wx1) * wy1;
          if (alpha > 0) {
            target[dst] = alpha;
          }
        }
      }
    }
  }
}

/** Bilinear sample at texel coordinates with WebGL `CLAMP_TO_EDGE` addressing. */
export function sampleClamped(surface: Surface, x: number, y: number, out: Float32Array) {
  const maxX = surface.width - 1;
  const maxY = surface.height - 1;
  const cx = x < 0 ? 0 : x > maxX ? maxX : x;
  const cy = y < 0 ? 0 : y > maxY ? maxY : y;
  const left = Math.floor(cx);
  const top = Math.floor(cy);
  const right = Math.min(left + 1, maxX);
  const bottom = Math.min(top + 1, maxY);
  const fx = cx - left;
  const fy = cy - top;
  const data = surface.data;
  const i00 = (top * surface.width + left) * 4;
  const i10 = (top * surface.width + right) * 4;
  const i01 = (bottom * surface.width + left) * 4;
  const i11 = (bottom * surface.width + right) * 4;
  for (let channel = 0; channel < 4; channel++) {
    const upper = (data[i00 + channel] ?? 0) * (1 - fx) + (data[i10 + channel] ?? 0) * fx;
    const lower = (data[i01 + channel] ?? 0) * (1 - fx) + (data[i11 + channel] ?? 0) * fx;
    out[channel] = upper * (1 - fy) + lower * fy;
  }
}

// ── Blur ──

// Below this sigma the blur convolves with the exact kernel; above it, three box passes approximate the
// Gaussian closely at constant cost per pixel, as Skia does for Canvas 2D blur filters.
const ExactBlurMaxSigma = 3;
const BoxPasses = 3;

/**
 * Gaussian blur of every channel inside `rect`. Pixels outside `rect` read as transparent and stay unchanged,
 * like a scissored WebGL pass over a cleared texture.
 */
export function blurSurface(surface: Surface, sigma: number, rect: PixelRect = getFullRect(surface)) {
  blurPlanes(surface.data, surface.width, 4, sigma, rect);
}

/** {@link blurSurface} for an interleaved buffer of `channels` planes (fast paths for 1 and 4 channels). */
export function blurPlanes(data: Float32Array, width: number, channels: number, sigma: number, rect: PixelRect) {
  const columns = rect.x1 - rect.x0;
  const rows = rect.y1 - rect.y0;
  if (sigma < 0.5 || columns <= 0 || rows <= 0) {
    return;
  }
  if (channels === 1 || channels === 4) {
    const weights = sigma <= ExactBlurMaxSigma ? buildGaussianWeights(sigma).weights : undefined;
    blurChannels(data, width, channels, rect, weights, weights ? [] : getBoxWidths(sigma));
    return;
  }
  const blurLine = createLineBlur(sigma, Math.max(columns, rows));
  const line = new Float64Array(Math.max(columns, rows));
  for (let channel = 0; channel < channels; channel++) {
    for (let y = rect.y0; y < rect.y1; y++) {
      const start = (y * width + rect.x0) * channels + channel;
      for (let x = 0; x < columns; x++) {
        line[x] = data[start + x * channels] ?? 0;
      }
      blurLine(line, columns);
      for (let x = 0; x < columns; x++) {
        data[start + x * channels] = line[x] ?? 0;
      }
    }
    for (let x = rect.x0; x < rect.x1; x++) {
      const start = (rect.y0 * width + x) * channels + channel;
      const stride = width * channels;
      for (let y = 0; y < rows; y++) {
        line[y] = data[start + y * stride] ?? 0;
      }
      blurLine(line, rows);
      for (let y = 0; y < rows; y++) {
        data[start + y * stride] = line[y] ?? 0;
      }
    }
  }
}

function buildGaussianWeights(sigma: number) {
  const radius = Math.ceil(sigma * 3);
  const weights = new Float32Array(radius * 2 + 1);
  let total = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma));
    weights[i] = w;
    total += w;
  }
  for (let i = 0; i < weights.length; i++) {
    weights[i] = (weights[i] ?? 0) / total;
  }
  return { radius, weights };
}

/** Returns a function that blurs the first `length` values of a line in place, with zeros past both ends. */
function createLineBlur(sigma: number, capacity: number) {
  const scratch = new Float64Array(capacity);
  if (sigma <= ExactBlurMaxSigma) {
    const radius = Math.ceil(sigma * 3);
    const kernel = Array.from({ length: radius * 2 + 1 }, (_, index) =>
      Math.exp(-((index - radius) ** 2) / (2 * sigma * sigma)),
    );
    const total = kernel.reduce((sum, weight) => sum + weight, 0);
    const weights = kernel.map((weight) => weight / total);
    return (line: Float64Array, length: number) => {
      for (let index = 0; index < length; index++) {
        let sum = 0;
        const from = Math.max(0, index - radius);
        const to = Math.min(length - 1, index + radius);
        for (let tap = from; tap <= to; tap++) {
          sum += (line[tap] ?? 0) * (weights[tap - index + radius] ?? 0);
        }
        scratch[index] = sum;
      }
      line.set(scratch.subarray(0, length));
    };
  }
  const widths = getBoxWidths(sigma);
  return (line: Float64Array, length: number) => {
    for (const boxWidth of widths) {
      const radius = (boxWidth - 1) / 2;
      let sum = 0;
      for (let tap = 0; tap <= Math.min(radius, length - 1); tap++) {
        sum += line[tap] ?? 0;
      }
      for (let index = 0; index < length; index++) {
        scratch[index] = sum / boxWidth;
        const entering = index + radius + 1;
        const leaving = index - radius;
        sum += (entering < length ? (line[entering] ?? 0) : 0) - (leaving >= 0 ? (line[leaving] ?? 0) : 0);
      }
      line.set(scratch.subarray(0, length));
    }
  };
}

/** Odd box widths whose three passes match a Gaussian of `sigma` (Kovesi, "Fast Almost-Gaussian Filtering"). */
function getBoxWidths(sigma: number) {
  const ideal = Math.sqrt((12 * sigma * sigma) / BoxPasses + 1);
  const lower = Math.floor(ideal) % 2 === 0 ? Math.floor(ideal) - 1 : Math.floor(ideal);
  const upper = lower + 2;
  const lowerCount = Math.round(
    (12 * sigma * sigma - BoxPasses * lower * lower - 4 * BoxPasses * lower - 3 * BoxPasses) / (-4 * lower - 4),
  );
  return Array.from({ length: BoxPasses }, (_, pass) => (pass < lowerCount ? lower : upper));
}

// ── Signed distance field ──

/** A signed distance field in render pixels, positive inside, with unit outward normals. */
export interface SdfField {
  readonly width: number;
  readonly height: number;
  readonly distance: Float32Array;
  readonly normalX: Float32Array;
  readonly normalY: Float32Array;
}

const Inside = 0.5;
const NormalStep = 2;

const NeighborXScratch = new Float64Array(9);
const NeighborDySqScratch = new Float64Array(9);
const NeighborDx = new Int8Array([-1, 0, 1, -1, 0, 1, -1, 0, 1]);
const NeighborDy = new Int8Array([-1, -1, -1, 0, 0, 0, 1, 1, 1]);

function getSdfBuffers(area: number, columns: number, rows: number) {
  // A contour seed is at most one texel from the center of its pixel.
  // Signed sixteenths therefore fit in a byte at any canvas resolution.
  const Row = rows <= 65_535 ? Uint16Array : Uint32Array;
  const { buffer, start } = filterWorkspace(columns * 24 + 8 + area * (4 + Row.BYTES_PER_ELEMENT));
  const vertexVal = new Float64Array(buffer, start, columns);
  const bounds = new Float64Array(buffer, start + columns * 8, columns + 1);
  const last = new Int32Array(buffer, start + columns * 16 + 8, columns);
  const vertices = new Int32Array(buffer, start + columns * 20 + 8, columns);
  const base = start + columns * 24 + 8;
  const seedRow = new Row(buffer, base, area);
  const bitsStart = base + seedRow.byteLength;
  const seedBits = new Uint16Array(buffer, bitsStart, area);
  const seedX = new Int8Array(buffer, bitsStart + 2 * area, area);
  const seedY = new Int8Array(buffer, bitsStart + 3 * area, area);
  seedRow.fill(0);
  seedBits.fill(0);
  return { seedBits, seedX, seedY, seedRow, last, vertices, vertexVal, bounds };
}

/**
 * Builds Liquid Composer's SDF field on a rectangular `width` × `height` coverage `mask`: subpixel seeds on the
 * 0.5 isoline, exact nearest seed (Felzenszwalb–Huttenlocher), signed distances clamped to `reach` texels, and
 * outward normals from central differences at ±2 texels. Outside `rect` the distance is `-reach`.
 */
export function buildSdfFieldRect(
  mask: Float32Array,
  width: number,
  height: number,
  rect: PixelRect,
  reach: number,
  pixelsPerTexel = 1,
  reusable?: SdfField,
): SdfField {
  const total = width * height;
  const storage = reusable?.width === width && reusable.height === height ? reusable : undefined;
  const signed = buildSignedDistances(mask, width, height, rect, reach, storage?.distance);
  const distance = pixelsPerTexel === 1 ? signed : new Float32Array(total).fill(-reach * pixelsPerTexel);
  const normalX = storage?.normalX.fill(0) ?? new Float32Array(total);
  const normalY = storage?.normalY.fill(0) ?? new Float32Array(total);
  const maxX = width - 1;
  const maxY = height - 1;
  const rx0 = rect.x0;
  const rx1 = rect.x1;
  const ix0 = Math.max(rx0, NormalStep);
  const ix1 = Math.min(rx1, width - NormalStep);

  for (let y = rect.y0; y < rect.y1; y++) {
    const rowOffset = y * width;
    const yUp = (y >= NormalStep ? y - NormalStep : 0) * width;
    const yDown = (y + NormalStep <= maxY ? y + NormalStep : maxY) * width;

    const leftEnd = Math.min(ix0, rx1);
    for (let x = rx0; x < leftEnd; x++) {
      const index = rowOffset + x;
      const xLeft = x >= NormalStep ? x - NormalStep : 0;
      const xRight = x + NormalStep <= maxX ? x + NormalStep : maxX;
      const gx = (signed[rowOffset + xRight] ?? -reach) - (signed[rowOffset + xLeft] ?? -reach);
      const gy = (signed[yDown + x] ?? -reach) - (signed[yUp + x] ?? -reach);
      if (gx !== 0 || gy !== 0) {
        const lenSq = gx * gx + gy * gy;
        const invLen = lenSq > 1e-8 ? -1 / Math.sqrt(lenSq) : -1e4;
        normalX[index] = gx * invLen;
        normalY[index] = gy * invLen;
      }
    }

    for (let x = ix0; x < ix1; x++) {
      const index = rowOffset + x;
      const gx = (signed[index + NormalStep] ?? -reach) - (signed[index - NormalStep] ?? -reach);
      const gy = (signed[yDown + x] ?? -reach) - (signed[yUp + x] ?? -reach);
      if (gx === 0 && gy === 0) {
        continue;
      }
      const lenSq = gx * gx + gy * gy;
      const invLen = lenSq > 1e-8 ? -1 / Math.sqrt(lenSq) : -1e4;
      normalX[index] = gx * invLen;
      normalY[index] = gy * invLen;
    }

    const rightStart = Math.max(ix1, rx0);
    for (let x = rightStart; x < rx1; x++) {
      const index = rowOffset + x;
      const xLeft = x >= NormalStep ? x - NormalStep : 0;
      const xRight = x + NormalStep <= maxX ? x + NormalStep : maxX;
      const gx = (signed[rowOffset + xRight] ?? -reach) - (signed[rowOffset + xLeft] ?? -reach);
      const gy = (signed[yDown + x] ?? -reach) - (signed[yUp + x] ?? -reach);
      if (gx !== 0 || gy !== 0) {
        const lenSq = gx * gx + gy * gy;
        const invLen = lenSq > 1e-8 ? -1 / Math.sqrt(lenSq) : -1e4;
        normalX[index] = gx * invLen;
        normalY[index] = gy * invLen;
      }
    }

    if (distance !== signed) {
      for (let x = rx0; x < rx1; x++) {
        distance[rowOffset + x] = (signed[rowOffset + x] ?? 0) * pixelsPerTexel;
      }
    }
  }
  return { width, height, distance, normalX, normalY };
}

/** Signed distances without normals, for effects that use only distance from the edge. */
export function buildSignedDistances(
  mask: Float32Array,
  width: number,
  height: number,
  rect: PixelRect,
  reach: number,
  target?: Float32Array,
): Float32Array {
  const total = width * height;
  const signed = (target?.length === total ? target : new Float32Array(total)).fill(-reach);
  const columns = rect.x1 - rect.x0;
  const rows = rect.y1 - rect.y0;
  if (columns <= 0 || rows <= 0) {
    return signed;
  }

  const area = columns * rows;
  const { seedBits, seedX, seedY, seedRow, last, vertices, vertexVal, bounds } = getSdfBuffers(area, columns, rows);
  const seedCount = findSeedsRect(mask, width, height, rect, signed, reach, seedBits, seedX, seedY);
  if (seedCount === 0 || reach <= 0) {
    return signed;
  }

  // Pass 1: successive seeds split a column at their midpoint. Fill only
  // their reachable rows, retaining the upper seed on a tie. Zero means
  // unreachable, so the stored local row is one-based.
  last.fill(-1, 0, columns);
  const limit = Math.floor(reach + 2);
  for (let ly = 0; ly < rows; ly++) {
    const bitRow = ly * columns;
    for (let column = 0; column < columns; column++) {
      if (((seedBits[bitRow + column] ?? 0) & CenterSeed) === 0) {
        continue;
      }
      const previous = last[column] ?? -1;
      last[column] = ly;
      const mid = previous < 0 ? -1 : (ly + previous) >> 1;
      if (previous >= 0) {
        const end = Math.min(mid, previous + limit);
        const stored = previous + 1;
        for (let k = previous + 1; k <= end; k++) {
          seedRow[k * columns + column] = stored;
        }
      }
      const stored = ly + 1;
      const start = Math.max(mid + 1, ly - limit);
      for (let k = start; k <= ly; k++) {
        seedRow[k * columns + column] = stored;
      }
    }
  }
  const lastRow = rows - 1;
  for (let column = 0; column < columns; column++) {
    const previous = last[column] ?? -1;
    if (previous < 0) {
      continue;
    }
    const end = Math.min(lastRow, previous + limit);
    const stored = previous + 1;
    for (let k = previous + 1; k <= end; k++) {
      seedRow[k * columns + column] = stored;
    }
  }

  // Pass 2 + refinement: lower envelope of parabolas (x - q)^2 + dy(q)^2 along each row,
  // then exact subpixel refinement over occupied 3x3 neighbor seeds.
  const reachSq = reach * reach;
  const coarseLimitSq = (reach + 2) * (reach + 2);
  const offsets = new Int32Array([-columns - 1, -columns, -columns + 1, -1, 0, 1, columns - 1, columns, columns + 1]);
  const nx = NeighborXScratch;
  const ndySq = NeighborDySqScratch;
  const rx0 = rect.x0;
  const ry0 = rect.y0;
  const rx1Last = rect.x1 - 1;

  for (let row = 0; row < rows; row++) {
    const seedRowBase = row * columns;
    let count = 0;
    for (let column = 0; column < columns; column++) {
      const found = (seedRow[seedRowBase + column] ?? 0) - 1;
      if (found < 0) {
        continue;
      }
      const dy = found - row;
      const curVal = dy * dy + column * column;
      while (count > 0) {
        const previous = vertices[count - 1] ?? 0;
        const crossing = (curVal - (vertexVal[count - 1] ?? 0)) / (2 * (column - previous));
        if (crossing > (bounds[count - 1] ?? Number.NEGATIVE_INFINITY)) {
          bounds[count] = crossing;
          break;
        }
        count--;
      }
      if (count === 0) {
        bounds[0] = Number.NEGATIVE_INFINITY;
      }
      vertices[count] = column;
      vertexVal[count] = curVal;
      count++;
      bounds[count] = Number.POSITIVE_INFINITY;
    }
    if (count === 0) {
      continue;
    }

    const y = ry0 + row;
    const rowOffset = y * width;

    for (let vertex = 0; vertex < count; vertex++) {
      const column = vertices[vertex] ?? 0;
      const centerX = rx0 + column;
      const foundLocalY = (seedRow[seedRowBase + column] ?? 0) - 1;
      const dy = foundLocalY - row;
      const span = Math.floor(Math.sqrt(coarseLimitSq - dy * dy));
      const x0 = Math.max(rx0, rx0 + Math.floor(bounds[vertex] ?? 0) + 1, centerX - span);
      const x1 = Math.min(rx1Last, rx0 + Math.floor(bounds[vertex + 1] ?? 0), centerX + span);
      if (x0 > x1) {
        continue;
      }
      const localCenter = foundLocalY * columns + column;
      const neighbors = seedBits[localCenter] ?? 0;
      let n = 0;
      for (let bits = neighbors; bits; bits &= bits - 1) {
        const neighbor = 31 - Math.clz32(bits & -bits);
        const sIndex = localCenter + (offsets[neighbor] ?? 0);
        const syDelta = dy + (NeighborDy[neighbor] ?? 0) + (seedY[sIndex] ?? 0) / SeedFixedPoint;
        const dySq = syDelta * syDelta;
        if (dySq < reachSq) {
          nx[n] = centerX + 0.5 + (NeighborDx[neighbor] ?? 0) + (seedX[sIndex] ?? 0) / SeedFixedPoint;
          ndySq[n] = dySq;
          n++;
        }
      }
      if (n === 0) {
        continue;
      }

      if (n === 5) {
        const sx0 = nx[0] ?? 0;
        const d0 = ndySq[0] ?? 0;
        const sx1 = nx[1] ?? 0;
        const d1 = ndySq[1] ?? 0;
        const sx2 = nx[2] ?? 0;
        const d2 = ndySq[2] ?? 0;
        const sx3 = nx[3] ?? 0;
        const d3 = ndySq[3] ?? 0;
        const sx4 = nx[4] ?? 0;
        const d4 = ndySq[4] ?? 0;
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          let dx = sx0 - px;
          let bestSq = dx * dx + d0;
          dx = sx1 - px;
          let s = dx * dx + d1;
          if (s < bestSq) {
            bestSq = s;
          }
          dx = sx2 - px;
          s = dx * dx + d2;
          if (s < bestSq) {
            bestSq = s;
          }
          dx = sx3 - px;
          s = dx * dx + d3;
          if (s < bestSq) {
            bestSq = s;
          }
          dx = sx4 - px;
          s = dx * dx + d4;
          if (s < bestSq) {
            bestSq = s;
          }
          if (bestSq < reachSq) {
            const index = rowOffset + x;
            signed[index] = (signed[index] ?? 0) > 0 ? Math.sqrt(bestSq) : -Math.sqrt(bestSq);
          }
        }
      } else if (n === 6) {
        const sx0 = nx[0] ?? 0;
        const d0 = ndySq[0] ?? 0;
        const sx1 = nx[1] ?? 0;
        const d1 = ndySq[1] ?? 0;
        const sx2 = nx[2] ?? 0;
        const d2 = ndySq[2] ?? 0;
        const sx3 = nx[3] ?? 0;
        const d3 = ndySq[3] ?? 0;
        const sx4 = nx[4] ?? 0;
        const d4 = ndySq[4] ?? 0;
        const sx5 = nx[5] ?? 0;
        const d5 = ndySq[5] ?? 0;
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          let dx = sx0 - px;
          let bestSq = dx * dx + d0;
          dx = sx1 - px;
          let s = dx * dx + d1;
          if (s < bestSq) {
            bestSq = s;
          }
          dx = sx2 - px;
          s = dx * dx + d2;
          if (s < bestSq) {
            bestSq = s;
          }
          dx = sx3 - px;
          s = dx * dx + d3;
          if (s < bestSq) {
            bestSq = s;
          }
          dx = sx4 - px;
          s = dx * dx + d4;
          if (s < bestSq) {
            bestSq = s;
          }
          dx = sx5 - px;
          s = dx * dx + d5;
          if (s < bestSq) {
            bestSq = s;
          }
          if (bestSq < reachSq) {
            const index = rowOffset + x;
            signed[index] = (signed[index] ?? 0) > 0 ? Math.sqrt(bestSq) : -Math.sqrt(bestSq);
          }
        }
      } else {
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5;
          let bestSq = reachSq;
          for (let k = 0; k < n; k++) {
            const dx = (nx[k] ?? 0) - px;
            const dSq = dx * dx + (ndySq[k] ?? 0);
            if (dSq < bestSq) {
              bestSq = dSq;
            }
          }
          if (bestSq < reachSq) {
            const index = rowOffset + x;
            signed[index] = (signed[index] ?? 0) > 0 ? Math.sqrt(bestSq) : -Math.sqrt(bestSq);
          }
        }
      }
    }
  }

  return signed;
}

// Seeds are stored in fixed point, 1/16 texel, as in the shader.
const SeedFixedPoint = 16;
const CenterSeed = 1 << 4;

function recordSeed(
  lx: number,
  ly: number,
  x: number,
  y: number,
  width: number,
  height: number,
  columns: number,
  rows: number,
  a: number,
  aR: number,
  aL: number,
  aD: number,
  aU: number,
  xR: boolean,
  xL: boolean,
  xD: boolean,
  xU: boolean,
  seedBits: Uint16Array,
  seedX: Int8Array,
  seedY: Int8Array,
) {
  const gx = getCrossingSlope(xR, xL, a, aR, aL);
  const gy = getCrossingSlope(xD, xU, a, aD, aU);
  const scale = (Inside - a) / Math.max(gx * gx + gy * gy, 1e-6);
  const offsetX = Math.min(1, Math.max(-1, gx * scale));
  const offsetY = Math.min(1, Math.max(-1, gy * scale));
  const maxLocalX = columns - 1;
  const sy0 = ly > 0 ? ly - 1 : 0;
  const sy1 = ly + 1 < rows ? ly + 1 : rows - 1;
  for (let sy = sy0; sy <= sy1; sy++) {
    const neighbor = sy * columns + lx;
    const bits = 1 << ((ly - sy + 1) * 3);
    if (lx > 0) {
      seedBits[neighbor - 1] = (seedBits[neighbor - 1] ?? 0) | (bits << 2);
    }
    seedBits[neighbor] = (seedBits[neighbor] ?? 0) | (bits << 1);
    if (lx < maxLocalX) {
      seedBits[neighbor + 1] = (seedBits[neighbor + 1] ?? 0) | bits;
    }
  }
  const localIndex = ly * columns + lx;
  seedX[localIndex] = quantizedOffset(x, offsetX, width);
  seedY[localIndex] = quantizedOffset(y, offsetY, height);
}

/** The `sdfSeed` shader: a subpixel point on the 0.5 isoline next to each texel where the isoline passes. */
function findSeedsRect(
  mask: Float32Array,
  width: number,
  height: number,
  rect: PixelRect,
  signed: Float32Array,
  reach: number,
  seedBits: Uint16Array,
  seedX: Int8Array,
  seedY: Int8Array,
): number {
  const columns = rect.x1 - rect.x0;
  const rows = rect.y1 - rect.y0;
  const maxX = width - 1;
  const maxY = height - 1;
  const rx0 = rect.x0;
  const rx1 = rect.x1;
  const ry0 = rect.y0;
  const ry1 = rect.y1;
  const ix0 = Math.max(rx0, 1);
  const ix1 = Math.min(rx1, maxX);
  let seedCount = 0;

  for (let y = ry0; y < ry1; y++) {
    const ly = y - ry0;
    const rowOffset = y * width;
    const hasUp = y > 0;
    const hasDown = y < maxY;
    const upOffset = (y - 1) * width;
    const downOffset = (y + 1) * width;

    if (hasUp && hasDown && ix1 > ix0) {
      if (rx0 === 0) {
        const a = mask[rowOffset] ?? 0;
        const inside = a >= Inside;
        if (inside) {
          signed[rowOffset] = reach;
        }
        const aR = maxX > 0 ? (mask[rowOffset + 1] ?? 0) : 0;
        const aD = mask[downOffset] ?? 0;
        const aU = mask[upOffset] ?? 0;
        const xR = aR >= Inside !== inside;
        const xL = inside;
        const xD = aD >= Inside !== inside;
        const xU = aU >= Inside !== inside;
        if (xR || xL || xD || xU) {
          recordSeed(
            0,
            ly,
            0,
            y,
            width,
            height,
            columns,
            rows,
            a,
            aR,
            0,
            aD,
            aU,
            xR,
            xL,
            xD,
            xU,
            seedBits,
            seedX,
            seedY,
          );
          seedCount++;
        }
      }

      let aL = mask[rowOffset + ix0 - 1] ?? 0;
      let inL = aL >= Inside;
      let a = mask[rowOffset + ix0] ?? 0;
      let inside = a >= Inside;
      for (let x = ix0; x < ix1; x++) {
        const index = rowOffset + x;
        if (inside) {
          signed[index] = reach;
        }
        const aR = mask[index + 1] ?? 0;
        const inR = aR >= Inside;
        const aD = mask[downOffset + x] ?? 0;
        const aU = mask[upOffset + x] ?? 0;
        if (inR !== inside || inL !== inside || aD >= Inside !== inside || aU >= Inside !== inside) {
          recordSeed(
            x - rx0,
            ly,
            x,
            y,
            width,
            height,
            columns,
            rows,
            a,
            aR,
            aL,
            aD,
            aU,
            inR !== inside,
            inL !== inside,
            aD >= Inside !== inside,
            aU >= Inside !== inside,
            seedBits,
            seedX,
            seedY,
          );
          seedCount++;
        }
        aL = a;
        inL = inside;
        a = aR;
        inside = inR;
      }

      if (rx1 === width && maxX >= ix1) {
        const index = rowOffset + maxX;
        const aEdge = mask[index] ?? 0;
        const inEdge = aEdge >= Inside;
        if (inEdge) {
          signed[index] = reach;
        }
        const aLeft = maxX > 0 ? (mask[index - 1] ?? 0) : 0;
        const aD = mask[downOffset + maxX] ?? 0;
        const aU = mask[upOffset + maxX] ?? 0;
        const xR = inEdge;
        const xL = aLeft >= Inside !== inEdge;
        const xD = aD >= Inside !== inEdge;
        const xU = aU >= Inside !== inEdge;
        if (xR || xL || xD || xU) {
          recordSeed(
            maxX - rx0,
            ly,
            maxX,
            y,
            width,
            height,
            columns,
            rows,
            aEdge,
            0,
            aLeft,
            aD,
            aU,
            xR,
            xL,
            xD,
            xU,
            seedBits,
            seedX,
            seedY,
          );
          seedCount++;
        }
      }
      continue;
    }

    for (let x = rx0; x < rx1; x++) {
      const index = rowOffset + x;
      const a = mask[index] ?? 0;
      const inside = a >= Inside;
      if (inside) {
        signed[index] = reach;
      }
      const aR = x < maxX ? (mask[index + 1] ?? 0) : 0;
      const aL = x > 0 ? (mask[index - 1] ?? 0) : 0;
      const aD = hasDown ? (mask[downOffset + x] ?? 0) : 0;
      const aU = hasUp ? (mask[upOffset + x] ?? 0) : 0;
      const xR = aR >= Inside !== inside;
      const xL = aL >= Inside !== inside;
      const xD = aD >= Inside !== inside;
      const xU = aU >= Inside !== inside;
      if (!(xR || xL || xD || xU)) {
        continue;
      }
      recordSeed(
        x - rx0,
        ly,
        x,
        y,
        width,
        height,
        columns,
        rows,
        a,
        aR,
        aL,
        aD,
        aU,
        xR,
        xL,
        xD,
        xU,
        seedBits,
        seedX,
        seedY,
      );
      seedCount++;
    }
  }
  return seedCount;
}

function getCrossingSlope(crossesNext: boolean, crossesPrevious: boolean, a: number, next: number, previous: number) {
  if (crossesNext && (!crossesPrevious || Math.abs(next - a) >= Math.abs(a - previous))) {
    return next - a;
  }
  return crossesPrevious ? a - previous : 0.5 * (next - previous);
}

function quantizedOffset(pixel: number, offset: number, size: number) {
  const center = pixel + 0.5;
  const position = Math.min(size, Math.max(0, center + offset));
  return Math.floor(position * SeedFixedPoint + 0.5) - center * SeedFixedPoint;
}
