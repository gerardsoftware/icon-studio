import { Effect } from 'effect';

import { PackageError } from '#errors';
import { readPngSize } from './png.ts';

/** The pixel edge of the PNG each `.icns` OSType holds. The `@2x` types share sizes with the `@1x` ones. */
export const IcnsChunkSizes = {
  icp4: 16,
  icp5: 32,
  icp6: 64,
  ic07: 128,
  ic08: 256,
  ic09: 512,
  ic10: 1024,
  ic11: 32,
  ic12: 64,
  ic13: 256,
  ic14: 512,
} as const;

export type IcnsChunkType = keyof typeof IcnsChunkSizes;

export interface IcnsEntry {
  readonly type: IcnsChunkType;
  readonly size: number;
  readonly png: Uint8Array;
}

/** One image chunk of a decoded `.icns` file. */
export interface IcnsEntryInfo {
  readonly type: IcnsChunkType;
  readonly width: number;
  readonly height: number;
  readonly offset: number;
  readonly byteLength: number;
}

// Every header is a 4-byte OSType and a big-endian 4-byte length that includes the header itself.
const HeaderLength = 8;
const Magic = 'icns';

/** Encodes PNG images into a big-endian `.icns` container. */
export const encodeIcns = Effect.fn('encodeIcns')(function* (
  entries: ReadonlyArray<IcnsEntry>,
): Effect.fn.Return<Uint8Array, PackageError> {
  if (entries.length === 0) {
    return yield* fail('An .icns file needs at least one image');
  }
  const types = new Set<string>();
  for (const entry of entries) {
    const expected = IcnsChunkSizes[entry.type];
    if (types.has(entry.type)) {
      return yield* fail(`Chunk ${entry.type} appears more than once`);
    }
    types.add(entry.type);
    if (entry.size !== expected) {
      return yield* fail(`Chunk ${entry.type} holds ${expected}px images, not ${entry.size}px`);
    }
    const actual = readPngSize(entry.png);
    if (!actual) {
      return yield* fail(`The ${entry.type} image is not a PNG`);
    }
    if (actual.width !== expected || actual.height !== expected) {
      return yield* fail(`The ${entry.type} image is ${actual.width} × ${actual.height}, expected ${expected}px`);
    }
  }

  const totalLength = HeaderLength + entries.reduce((sum, entry) => sum + HeaderLength + entry.png.length, 0);
  const output = new Uint8Array(totalLength);
  const view = new DataView(output.buffer);
  writeType(output, 0, Magic);
  view.setUint32(4, totalLength);
  let offset = HeaderLength;
  for (const entry of entries) {
    writeType(output, offset, entry.type);
    view.setUint32(offset + 4, HeaderLength + entry.png.length);
    output.set(entry.png, offset + HeaderLength);
    offset += HeaderLength + entry.png.length;
  }
  return output;
});

/** Reads an `.icns` container and checks its length, chunk types, and that every chunk is a PNG of the right size. */
export const decodeIcns = Effect.fn('decodeIcns')(function* (
  bytes: Uint8Array,
): Effect.fn.Return<ReadonlyArray<IcnsEntryInfo>, PackageError> {
  if (bytes.length < HeaderLength || readType(bytes, 0) !== Magic) {
    return yield* fail('The file does not start with the "icns" magic');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const declaredLength = view.getUint32(4);
  if (declaredLength !== bytes.length) {
    return yield* fail(`The header declares ${declaredLength} bytes but the file has ${bytes.length}`);
  }

  const entries: Array<IcnsEntryInfo> = [];
  let offset = HeaderLength;
  while (offset < bytes.length) {
    if (offset + HeaderLength > bytes.length) {
      return yield* fail(`A chunk header at byte ${offset} is cut off`);
    }
    const type = readType(bytes, offset);
    const chunkLength = view.getUint32(offset + 4);
    if (chunkLength < HeaderLength || offset + chunkLength > bytes.length) {
      return yield* fail(`Chunk "${type}" at byte ${offset} has an invalid length ${chunkLength}`);
    }
    if (!isChunkType(type)) {
      return yield* fail(`Chunk "${type}" at byte ${offset} is not a supported PNG icon type`);
    }
    const expected = IcnsChunkSizes[type];
    const actual = readPngSize(bytes.subarray(offset + HeaderLength, offset + chunkLength));
    if (!actual) {
      return yield* fail(`Chunk ${type} is not a PNG`);
    }
    if (actual.width !== expected || actual.height !== expected) {
      return yield* fail(`Chunk ${type} is ${actual.width} × ${actual.height}, expected ${expected}px`);
    }
    entries.push({
      type,
      width: actual.width,
      height: actual.height,
      offset: offset + HeaderLength,
      byteLength: chunkLength - HeaderLength,
    });
    offset += chunkLength;
  }
  if (entries.length === 0) {
    return yield* fail('The .icns file has no images');
  }
  return entries;
});

function isChunkType(type: string): type is IcnsChunkType {
  return Object.hasOwn(IcnsChunkSizes, type);
}

function writeType(output: Uint8Array, offset: number, type: string) {
  output.set(new TextEncoder().encode(type), offset);
}

function readType(bytes: Uint8Array, offset: number) {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

function fail(message: string) {
  return Effect.fail(new PackageError({ target: 'icns', message }));
}
