import { Effect } from 'effect';

import { PackageError } from '#errors';
import type { RenderError } from '#errors';
import { MasterSize } from './files.ts';
import { decodeIco, encodeIco } from './ico.ts';
import type { PackagerContext, PackagerResult } from './types.ts';

/** Sizes Windows picks from for taskbar, Explorer views and the Start menu. */
export const WindowsIcoSizes = [16, 24, 32, 48, 64, 128, 256] as const;

/** Emits `windows/icon.ico` with every size, reduced from the squircle master (or `targets.windows.enclosure`). */
export const packageWindows = Effect.fn('packageWindows')(function* (
  ctx: PackagerContext,
): Effect.fn.Return<PackagerResult, PackageError | RenderError> {
  const master = yield* ctx.render({ target: 'windows', size: MasterSize });
  const entries = yield* Effect.forEach(WindowsIcoSizes, (size) =>
    Effect.map(ctx.images.downsamplePng(master, size, { alpha: 'preserve' }), (png) => ({ size, png })),
  );
  const ico = yield* encodeIco(entries);
  const decoded = yield* decodeIco(ico);
  const sizes = decoded.map((entry) => entry.width);
  if (sizes.join() !== WindowsIcoSizes.join()) {
    return yield* Effect.fail(
      new PackageError({ target: 'windows', message: `icon.ico decodes to sizes ${sizes.join(', ')}` }),
    );
  }
  return {
    files: [{ path: 'windows/icon.ico', target: 'windows', format: 'ico', bytes: ico, width: 256, height: 256 }],
    warnings: [],
  };
});
