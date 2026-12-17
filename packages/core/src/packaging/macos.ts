import { Effect } from 'effect';

import { PackageError } from '#errors';
import type { RenderError } from '#errors';
import { packageAppleIconBundle } from './apple.ts';
import { MasterSize } from './files.ts';
import { IcnsChunkSizes, decodeIcns, encodeIcns } from './icns.ts';
import type { IcnsChunkType } from './icns.ts';
import type { PackagerContext, PackagerResult } from './types.ts';

/** The chunks of `icon.icns`, smallest first: every macOS size at 1x and 2x. */
export const MacosIcnsChunks: ReadonlyArray<IcnsChunkType> = [
  'icp4',
  'icp5',
  'ic11',
  'icp6',
  'ic12',
  'ic07',
  'ic08',
  'ic13',
  'ic09',
  'ic14',
  'ic10',
];

/** The macOS HIG keeps the icon shape inside 824 of 1024 points, leaving room for the shadow. */
export const MacosInsetScale = 824 / 1024;

/** Emits the native `macos/AppIcon.icon/` bundle and `macos/icon.icns` with the HIG inset and drop shadow. */
export const packageMacos = Effect.fn('packageMacos')(function* (
  ctx: PackagerContext,
): Effect.fn.Return<PackagerResult, PackageError | RenderError> {
  const bundle = yield* packageAppleIconBundle(ctx, 'macos', 'macos');
  const master = yield* ctx.render({ target: 'macos', size: MasterSize });
  const settings = ctx.resolved.config.targets?.macos;

  const pngs = new Map<number, Uint8Array>();
  for (const size of new Set(MacosIcnsChunks.map((type) => IcnsChunkSizes[type]))) {
    pngs.set(
      size,
      yield* ctx.images.downsamplePng(master, size, {
        alpha: 'preserve',
        insetScale: MacosInsetScale,
        dropShadow: settings?.effects !== 'none' && settings?.materialIntensity !== 0,
      }),
    );
  }
  const entries = MacosIcnsChunks.map((type) => {
    const size = IcnsChunkSizes[type];
    return { type, size, png: pngs.get(size) ?? new Uint8Array() };
  });
  const icns = yield* encodeIcns(entries);
  const decoded = yield* decodeIcns(icns);
  const types = decoded.map((entry) => entry.type);
  if (types.join() !== MacosIcnsChunks.join()) {
    return yield* Effect.fail(
      new PackageError({ target: 'macos', message: `icon.icns decodes to chunks ${types.join(', ')}` }),
    );
  }

  return {
    files: [
      ...bundle.files,
      { path: 'macos/icon.icns', target: 'macos', format: 'icns', bytes: icns, width: 1024, height: 1024 },
    ],
    warnings: bundle.warnings,
  };
});
