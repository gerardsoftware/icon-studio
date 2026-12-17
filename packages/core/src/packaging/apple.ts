import { Effect } from 'effect';

import { PackageError } from '#errors';
import type { RenderError } from '#errors';
import type { TargetName } from '#recipe/schema';
import type { PackagedFile, PackagerContext } from './types.ts';

/** The bundle name both iOS and macOS outputs use, so Xcode projects can reference a stable path. */
export const AppleIconBundleName = 'AppIcon.icon';

/** Copies the shared native `.icon` bundle into `<dir>/AppIcon.icon/`. */
export const packageAppleIconBundle = Effect.fn('packageAppleIconBundle')(function* (
  ctx: PackagerContext,
  target: TargetName,
  dir: string,
): Effect.fn.Return<
  { readonly files: ReadonlyArray<PackagedFile>; readonly warnings: ReadonlyArray<string> },
  PackageError | RenderError
> {
  const bundle = yield* ctx.getAppleIcon(target);
  if (!bundle.files['icon.json']) {
    return yield* Effect.fail(new PackageError({ target, message: `${bundle.name} has no icon.json` }));
  }
  const files = Object.entries(bundle.files)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([name, bytes]): PackagedFile => ({
      path: `${dir}/${AppleIconBundleName}/${name}`,
      target,
      format: 'icon',
      bytes,
    }));
  return { files, warnings: bundle.warnings };
});
