import { Effect } from 'effect';

import { PackageError } from '#errors';
import { readPngSize } from './png.ts';

export interface IcoEntry {
  /** Edge length in pixels, 1 to 256. */
  readonly size: number;
  readonly png: Uint8Array;
}

/** One image of a decoded `.ico` file. */
export interface IcoEntryInfo {
  readonly width: number;
  readonly height: number;
  readonly bitCount: number;
  readonly offset: number;
  readonly byteLength: number;
}

// ICONDIR is 6 bytes; each ICONDIRENTRY is 16 bytes. All fields are little-endian.
const HeaderLength = 6;
const EntryLength = 16;
const IconType = 1;
const MaxIcoSize = 256;
const TrueColorBits = 32;

/** Encodes PNG images into a multi-resolution `.ico` file, PNG payloads stored as-is (Windows Vista and later). */
export const encodeIco = Effect.fn('encodeIco')(function* (
  entries: ReadonlyArray<IcoEntry>,
): Effect.fn.Return<Uint8Array, PackageError> {
  if (entries.length === 0) {
    return yield* fail('An .ico file needs at least one image');
  }
  const sizes = new Set<number>();
  for (const entry of entries) {
    if (!Number.isInteger(entry.size) || entry.size < 1 || entry.size > MaxIcoSize) {
      return yield* fail(`Icon size ${entry.size} is outside 1 to ${MaxIcoSize} pixels`);
    }
    if (sizes.has(entry.size)) {
      return yield* fail(`Icon size ${entry.size} appears more than once`);
    }
    sizes.add(entry.size);
    const actual = readPngSize(entry.png);
    if (!actual) {
      return yield* fail(`The ${entry.size}px image is not a PNG`);
    }
    if (actual.width !== entry.size || actual.height !== entry.size) {
      return yield* fail(`The ${entry.size}px image is ${actual.width} × ${actual.height}`);
    }
  }

  const directoryLength = HeaderLength + EntryLength * entries.length;
  const totalLength = directoryLength + entries.reduce((sum, entry) => sum + entry.png.length, 0);
  const output = new Uint8Array(totalLength);
  const view = new DataView(output.buffer);
  view.setUint16(0, 0, true);
  view.setUint16(2, IconType, true);
  view.setUint16(4, entries.length, true);

  let offset = directoryLength;
  for (const [index, entry] of entries.entries()) {
    const at = HeaderLength + index * EntryLength;
    // A width or height of 256 does not fit in a byte; the format stores it as 0.
    view.setUint8(at, entry.size % MaxIcoSize);
    view.setUint8(at + 1, entry.size % MaxIcoSize);
    view.setUint8(at + 2, 0);
    view.setUint8(at + 3, 0);
    view.setUint16(at + 4, 1, true);
    view.setUint16(at + 6, TrueColorBits, true);
    view.setUint32(at + 8, entry.png.length, true);
    view.setUint32(at + 12, offset, true);
    output.set(entry.png, offset);
    offset += entry.png.length;
  }
  return output;
});

/** Reads an `.ico` directory and checks that every image is a PNG whose pixel size matches its entry. */
export const decodeIco = Effect.fn('decodeIco')(function* (
  bytes: Uint8Array,
): Effect.fn.Return<ReadonlyArray<IcoEntryInfo>, PackageError> {
  if (bytes.length < HeaderLength) {
    return yield* fail(`The .ico file is ${bytes.length} bytes, shorter than its header`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0, true) !== 0 || view.getUint16(2, true) !== IconType) {
    return yield* fail('The .ico header is not an icon directory (reserved 0, type 1)');
  }
  const count = view.getUint16(4, true);
  if (count === 0) {
    return yield* fail('The .ico file has no images');
  }
  const directoryLength = HeaderLength + EntryLength * count;
  if (bytes.length < directoryLength) {
    return yield* fail(`The .ico directory lists ${count} images but the file ends inside it`);
  }

  const entries: Array<IcoEntryInfo> = [];
  for (let index = 0; index < count; index++) {
    const at = HeaderLength + index * EntryLength;
    const width = view.getUint8(at) || MaxIcoSize;
    const height = view.getUint8(at + 1) || MaxIcoSize;
    const byteLength = view.getUint32(at + 8, true);
    const offset = view.getUint32(at + 12, true);
    if (offset < directoryLength || offset + byteLength > bytes.length) {
      return yield* fail(`Image ${index} (${width}px) lies outside the file`);
    }
    const actual = readPngSize(bytes.subarray(offset, offset + byteLength));
    if (!actual) {
      return yield* fail(`Image ${index} (${width}px) is not a PNG`);
    }
    if (actual.width !== width || actual.height !== height) {
      return yield* fail(`Image ${index} is listed as ${width} × ${height} but is ${actual.width} × ${actual.height}`);
    }
    entries.push({ width, height, bitCount: view.getUint16(at + 6, true), offset, byteLength });
  }
  return entries;
});

function fail(message: string) {
  return Effect.fail(new PackageError({ target: 'ico', message }));
}
