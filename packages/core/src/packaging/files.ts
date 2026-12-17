import { Effect } from 'effect';

import { PackageError } from '#errors';
import { decodeIcns } from './icns.ts';
import { decodeIco } from './ico.ts';
import { inspectPng } from './png.ts';
import type { AlphaPolicy, ArtifactFormat, PackagedFile } from './types.ts';

/** Minimum edge of a rendered master before resizing. */
export const MasterSize = 1024;

export function createPngFile(
  filePath: string,
  target: PackagedFile['target'],
  bytes: Uint8Array,
  size: number,
  alpha: AlphaPolicy,
): PackagedFile {
  return { path: filePath, target, format: 'png', bytes, width: size, height: size, alpha };
}

export function createTextFile(
  filePath: string,
  target: PackagedFile['target'],
  format: ArtifactFormat,
  text: string,
): PackagedFile {
  return { path: filePath, target, format, bytes: new TextEncoder().encode(text) };
}

/**
 * Reads an emitted file back and checks it against what its packager declared: PNG dimensions and opacity,
 * `.ico` and `.icns` structure, and JSON syntax.
 */
export const verifyPackagedFile = Effect.fn('verifyPackagedFile')(function* (
  file: PackagedFile,
): Effect.fn.Return<void, PackageError> {
  const fail = (message: string) =>
    Effect.fail(new PackageError({ target: file.target, message: `${file.path}: ${message}` }));
  switch (file.format) {
    case 'png': {
      const inspection = yield* inspectPng(file.bytes).pipe(
        Effect.mapError(
          (error) => new PackageError({ target: file.target, message: `${file.path}: ${error.message}`, cause: error }),
        ),
      );
      if (inspection.width !== file.width || inspection.height !== file.height) {
        return yield* fail(
          `is ${inspection.width} × ${inspection.height}, expected ${file.width ?? '?'} × ${file.height ?? '?'}`,
        );
      }
      if (file.alpha === 'opaque' && !inspection.isOpaque) {
        return yield* fail('must be fully opaque but has transparent pixels');
      }
      if (file.alpha === 'preserve' && !inspection.hasAlpha) {
        return yield* fail('must keep its alpha channel');
      }
      return;
    }
    case 'ico': {
      const entries = yield* decodeIco(file.bytes);
      if (Math.max(...entries.map((entry) => entry.width)) !== file.width) {
        return yield* fail(`largest entry is not ${file.width ?? '?'}px`);
      }
      return;
    }
    case 'icns': {
      const entries = yield* decodeIcns(file.bytes);
      if (Math.max(...entries.map((entry) => entry.width)) !== file.width) {
        return yield* fail(`largest entry is not ${file.width ?? '?'}px`);
      }
      return;
    }
    case 'json': {
      const text = new TextDecoder().decode(file.bytes);
      const isValid = yield* Effect.try({ try: () => JSON.parse(text) as unknown, catch: () => undefined }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (!isValid) {
        return yield* fail('is not valid JSON');
      }
      return;
    }
    default:
      return;
  }
});
