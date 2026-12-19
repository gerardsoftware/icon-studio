// A PNG codec in TypeScript over fflate's zlib, so PNGs encode and decode identically in Node, browsers and
// workers. Canvas `toBlob` and `convertToBlob` always emit 32-bit RGBA; this encoder can write true 24-bit RGB.

import { Effect } from 'effect';
import { unzlibSync, zlibSync } from 'fflate';

import { PackageError } from '#errors';
import type { AlphaPolicy, Rgb } from './types.ts';

const PngSignature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// The IHDR chunk always comes first: 4-byte length (13), the `IHDR` type, then width and height.
const IhdrLength = 13;
const IhdrType = 0x49_48_44_52;
const MinimumPngLength = 24;

/** The pixel size in a PNG's IHDR header, or `undefined` when `bytes` does not start with a valid PNG header. */
export function readPngSize(bytes: Uint8Array): { readonly width: number; readonly height: number } | undefined {
  if (bytes.length < MinimumPngLength || !PngSignature.every((byte, index) => bytes[index] === byte)) {
    return undefined;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) !== IhdrLength || view.getUint32(12) !== IhdrType) {
    return undefined;
  }
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export interface PngEncodeOptions {
  /** `preserve` writes 32-bit RGBA; `opaque` flattens onto `background` and writes 24-bit RGB. Defaults to `preserve`. */
  readonly alpha?: AlphaPolicy;
  /** The color behind transparent pixels when `alpha` is `opaque`. Defaults to white. */
  readonly background?: Rgb;
}

const White: Rgb = { r: 255, g: 255, b: 255 };
const ColorTypeRgb = 2;
const ColorTypeRgba = 6;
const MaxCompression = 9;

/** Encodes straight 8-bit RGBA pixels as a PNG: RGBA (color type 6), or RGB (color type 2) when `opaque`. */
export function encodePng(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: PngEncodeOptions = {},
): Uint8Array {
  if (rgba.length !== width * height * 4) {
    throw new Error(`Expected ${width * height * 4} RGBA bytes for ${width} × ${height}, got ${rgba.length}`);
  }
  const isOpaque = options.alpha === 'opaque';
  const channels = isOpaque ? 3 : 4;
  const samples = isOpaque ? flattenToRgb(rgba, options.background ?? White) : rgba;

  const header = new Uint8Array(IhdrLength);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, isOpaque ? ColorTypeRgb : ColorTypeRgba, 0, 0, 0], 8);

  const idat = zlibSync(filterRows(samples, width, height, channels), { level: MaxCompression });
  return concat([
    PngSignature,
    createChunk('IHDR', header),
    createChunk('IDAT', idat),
    createChunk('IEND', new Uint8Array()),
  ]);
}

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  /** Samples per pixel as stored: 1 gray, 2 gray and alpha, 3 RGB or palette, 4 RGBA or palette with tRNS. */
  readonly channels: number;
  readonly hasAlpha: boolean;
  /** Straight 8-bit RGBA, whatever the stored format. */
  readonly data: Uint8ClampedArray<ArrayBuffer>;
}

// Preallocate for exported icons, but never reserve unbounded memory based on an input header.
const MaxInflatePreallocation = 8 * 1024 * 1024;
const ChannelsByColorType = new Map([
  [0, 1],
  [2, 3],
  [3, 1],
  [4, 2],
  [6, 4],
]);

/** Decodes a non-interlaced PNG of any color type and bit depth to straight 8-bit RGBA. */
export function decodePng(bytes: Uint8Array): DecodedPng {
  const size = readPngSize(bytes);
  if (!size) {
    throw new Error('Not a PNG file');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bitDepth = bytes[24] ?? 0;
  const colorType = bytes[25] ?? 0;
  const interlace = bytes[28] ?? 0;
  const stored = ChannelsByColorType.get(colorType);
  if (stored === undefined || ![1, 2, 4, 8, 16].includes(bitDepth)) {
    throw new Error(`Unsupported PNG color type ${colorType} at bit depth ${bitDepth}`);
  }
  if (interlace !== 0) {
    throw new Error('Interlaced PNGs are not supported');
  }

  const idat: Array<Uint8Array> = [];
  let palette: Uint8Array = new Uint8Array();
  let transparency: Uint8Array | undefined;
  let hasIend = false;
  let offset = PngSignature.length;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) {
      throw new Error('Truncated PNG chunk header');
    }
    const length = view.getUint32(offset);
    if (offset + 12 + length > bytes.length) {
      throw new Error('Truncated PNG chunk');
    }
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'PLTE') {
      palette = body;
    } else if (type === 'tRNS') {
      transparency = body;
    } else if (type === 'IEND') {
      hasIend = true;
      break;
    }
  }
  if (!hasIend) {
    throw new Error('Missing PNG IEND chunk');
  }
  const firstChunk = idat[0];
  if (!firstChunk) {
    throw new Error('PNG contains no IDAT chunks');
  }

  const { width, height } = size;
  const bitsPerPixel = stored * bitDepth;
  const stride = Math.ceil((width * bitsPerPixel) / 8);
  const compressed = idat.length === 1 ? firstChunk : concat(idat);
  const rows = unfilterRows(compressed, stride, height, bitsPerPixel);

  // The two formats emitted by our encoders already have byte-aligned, straight color samples.
  if (bitDepth === 8 && !transparency) {
    if (colorType === ColorTypeRgba) {
      return { width, height, channels: 4, hasAlpha: true, data: new Uint8ClampedArray(rows.buffer) };
    }
    if (colorType === ColorTypeRgb) {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let source = 0, target = 0; source < rows.length; source += 3, target += 4) {
        data[target] = rows[source] ?? 0;
        data[target + 1] = rows[source + 1] ?? 0;
        data[target + 2] = rows[source + 2] ?? 0;
        data[target + 3] = 255;
      }
      return { width, height, channels: 3, hasAlpha: false, data };
    }
  }

  const maxSample = (1 << Math.min(bitDepth, 8)) - 1;
  const readSample = (row: number, index: number) => {
    const rowStart = row * stride;
    if (bitDepth === 16) {
      const high = rows[rowStart + index * 2] ?? 0;
      const low = rows[rowStart + index * 2 + 1] ?? 0;
      return (high << 8) | low;
    }
    if (bitDepth === 8) {
      return rows[rowStart + index] ?? 0;
    }
    const bit = index * bitDepth;
    const byte = rows[rowStart + (bit >> 3)] ?? 0;
    return (byte >> (8 - bitDepth - (bit & 7))) & maxSample;
  };
  const scale = (value: number) => {
    if (bitDepth === 16) {
      return value >> 8;
    }
    return bitDepth === 8 ? value : Math.round((value * 255) / maxSample);
  };
  const transparentKey = transparency && colorType !== 3 ? readTransparentKey(transparency, colorType) : undefined;
  const isGray = colorType === 0 || colorType === 4;
  const hasAlphaChannel = colorType === 4 || colorType === 6;

  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      const first = x * stored;
      if (colorType === 3) {
        const entry = readSample(y, first);
        const start = entry * 3;
        data[target] = palette[start] ?? 0;
        data[target + 1] = palette[start + 1] ?? 0;
        data[target + 2] = palette[start + 2] ?? 0;
        data[target + 3] = transparency?.[entry] ?? 255;
        continue;
      }
      const r = readSample(y, first);
      const g = isGray ? r : readSample(y, first + 1);
      const b = isGray ? r : readSample(y, first + 2);
      data[target] = scale(r);
      data[target + 1] = scale(g);
      data[target + 2] = scale(b);
      // Compare tRNS at the stored precision, before dropping low bytes or scaling gray values.
      const isKeyed = transparentKey?.[0] === r && (isGray || (transparentKey[1] === g && transparentKey[2] === b));
      data[target + 3] = hasAlphaChannel ? scale(readSample(y, first + stored - 1)) : isKeyed ? 0 : 255;
    }
  }
  const hasTransparency = transparency !== undefined;
  return {
    width,
    height,
    channels: colorType === 3 ? (hasTransparency ? 4 : 3) : stored,
    hasAlpha: hasAlphaChannel || hasTransparency,
    data,
  };
}

/** What a PNG actually contains, read back after encoding. */
export interface PngInspection {
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly hasAlpha: boolean;
  /** True when every pixel is fully opaque. */
  readonly isOpaque: boolean;
  /** Alpha at the top-left, top-right, bottom-right and bottom-left pixels, 0 to 255. */
  readonly cornerAlpha: readonly [number, number, number, number];
}

/** Reads a PNG's real dimensions, channels and transparency, for validating what a packager emitted. */
export const inspectPng = Effect.fn('inspectPng')(function* (
  png: Uint8Array,
): Effect.fn.Return<PngInspection, PackageError> {
  if (!readPngSize(png)) {
    return yield* Effect.fail(new PackageError({ target: 'image', message: 'Expected a PNG' }));
  }
  const decoded = yield* Effect.try({
    try: () => decodePng(png),
    catch: (cause) =>
      new PackageError({
        target: 'image',
        message: `Cannot decode the image: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      }),
  });
  const { width, height, data } = decoded;
  const alphaAt = (x: number, y: number) => data[(y * width + x) * 4 + 3] ?? 0;
  let isOpaque = true;
  for (let index = 3; index < data.length && isOpaque; index += 4) {
    isOpaque = data[index] === 255;
  }
  return {
    width,
    height,
    channels: decoded.channels,
    hasAlpha: decoded.hasAlpha,
    isOpaque,
    cornerAlpha: [alphaAt(0, 0), alphaAt(width - 1, 0), alphaAt(width - 1, height - 1), alphaAt(0, height - 1)],
  };
});

/** Composites straight RGBA over `background` and drops the alpha channel. */
export function flattenToRgb(rgba: Uint8Array | Uint8ClampedArray, background: Rgb) {
  const rgb = new Uint8Array((rgba.length / 4) * 3);
  for (let source = 0, target = 0; source < rgba.length; source += 4, target += 3) {
    const alpha = (rgba[source + 3] ?? 0) / 255;
    rgb[target] = Math.round((rgba[source] ?? 0) * alpha + background.r * (1 - alpha));
    rgb[target + 1] = Math.round((rgba[source + 1] ?? 0) * alpha + background.g * (1 - alpha));
    rgb[target + 2] = Math.round((rgba[source + 2] ?? 0) * alpha + background.b * (1 - alpha));
  }
  return rgb;
}

/** Prefixes each row with the PNG filter (None, Sub, Up, Average or Paeth) that minimizes its absolute sum. */
function filterRows(samples: Uint8Array | Uint8ClampedArray, width: number, height: number, channels: number) {
  const stride = width * channels;
  const output = new Uint8Array(height * (stride + 1));
  const candidate = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = samples.subarray(y * stride, (y + 1) * stride);
    const above = y > 0 ? samples.subarray((y - 1) * stride, y * stride) : undefined;
    let bestFilter = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    for (let filter = 0; filter <= 4; filter++) {
      let score = 0;
      for (let index = 0; index < stride; index++) {
        const value = (row[index] ?? 0) - predict(filter, row, above, index, channels);
        candidate[index] = value;
        // Signed distance from zero: small residuals compress best.
        score += (value & 0xff) < 128 ? value & 0xff : 256 - (value & 0xff);
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = filter;
      }
    }
    const start = y * (stride + 1);
    output[start] = bestFilter;
    for (let index = 0; index < stride; index++) {
      output[start + 1 + index] = (row[index] ?? 0) - predict(bestFilter, row, above, index, channels);
    }
  }
  return output;
}

/** Reverses each row's filter, returning the raw scanlines without filter bytes. */
function unfilterRows(compressed: Uint8Array, stride: number, height: number, bitsPerPixel: number) {
  const expectedLength = height * (stride + 1);
  const filtered = unzlibSync(compressed, {
    out: expectedLength <= MaxInflatePreallocation ? new Uint8Array(expectedLength) : undefined,
  });
  if (filtered.length < expectedLength) {
    throw new Error(`Truncated PNG image data: expected ${expectedLength} bytes, got ${filtered.length}`);
  }
  const bytesPerPixel = Math.max(1, bitsPerPixel >> 3);
  const rows = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = filtered[y * (stride + 1)];
    if (filter === undefined || filter > 4) {
      throw new Error(`Unsupported PNG filter type ${String(filter)} on row ${y}`);
    }
    const source = filtered.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    if (filter === 0) {
      rows.set(source, y * stride);
      continue;
    }
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const above = y > 0 ? rows.subarray((y - 1) * stride, y * stride) : undefined;
    for (let index = 0; index < stride; index++) {
      row[index] = (source[index] ?? 0) + predict(filter, row, above, index, bytesPerPixel);
    }
  }
  return rows;
}

/** The PNG filter prediction for byte `index` of `row` from its left, upper and upper-left neighbors. */
function predict(
  filter: number,
  row: Uint8Array | Uint8ClampedArray,
  above: Uint8Array | Uint8ClampedArray | undefined,
  index: number,
  bytesPerPixel: number,
) {
  const left = index >= bytesPerPixel ? (row[index - bytesPerPixel] ?? 0) : 0;
  const up = above?.[index] ?? 0;
  switch (filter) {
    case 1:
      return left;
    case 2:
      return up;
    case 3:
      return (left + up) >> 1;
    case 4: {
      const upperLeft = index >= bytesPerPixel ? (above?.[index - bytesPerPixel] ?? 0) : 0;
      const estimate = left + up - upperLeft;
      const toLeft = Math.abs(estimate - left);
      const toUp = Math.abs(estimate - up);
      const toUpperLeft = Math.abs(estimate - upperLeft);
      if (toLeft <= toUp && toLeft <= toUpperLeft) {
        return left;
      }
      return toUp <= toUpperLeft ? up : upperLeft;
    }
    default:
      return 0;
  }
}

/** The gray or RGB sample values that `tRNS` marks transparent, in full stored precision. */
function readTransparentKey(transparency: Uint8Array, colorType: number) {
  const count = colorType === 0 ? 1 : 3;
  if (transparency.length < count * 2) {
    throw new Error('Truncated PNG tRNS chunk');
  }
  const view = new DataView(transparency.buffer, transparency.byteOffset, transparency.byteLength);
  return Array.from({ length: count }, (_, index) => view.getUint16(index * 2));
}

function createChunk(type: string, body: Uint8Array) {
  const chunk = new Uint8Array(12 + body.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, body.length);
  chunk.set(new TextEncoder().encode(type), 4);
  chunk.set(body, 8);
  view.setUint32(8 + body.length, crc32(chunk.subarray(4, 8 + body.length)));
  return chunk;
}

const CrcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xed_b8_83_20 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(bytes: Uint8Array) {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc = (CrcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

function concat(parts: ReadonlyArray<Uint8Array>) {
  const output = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}
