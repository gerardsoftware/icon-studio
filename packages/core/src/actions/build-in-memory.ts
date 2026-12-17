import { Effect } from 'effect';
import { zipSync } from 'fflate';

import type { PackageError, RecipeError, RenderError } from '#errors';
import { createBrowserImageEngine } from '#browser-rasterizer';
import type { ImageEngine } from '#image-engine';
import type { BuildManifest } from '#packaging/build-manifest';
import type { ResolvedRecipe } from '#recipe/resolve';
import type { TargetName } from '#recipe/schema';
import { createRendererSession } from '#renderer/session';
import type { RenderingOptions } from '#renderer/session';
import { packageIcons, selectTargets } from './package.ts';

export interface InMemoryBuildOptions extends RenderingOptions {
  readonly resolved: ResolvedRecipe;
  /** Platforms to build in addition to standalone exports. Defaults to every enabled target. */
  readonly targets?: ReadonlyArray<TargetName>;
  /** The engine for a new session. Defaults to `createBrowserImageEngine()`, which needs a DOM or worker canvas. */
  readonly imageEngine?: ImageEngine;
}

export interface InMemoryBuildResult {
  readonly manifest: BuildManifest;
  /** Every file keyed by its path, including the report when requested. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  /** The same files as a ZIP archive. */
  readonly zip: Uint8Array;
  readonly warnings: ReadonlyArray<string>;
}

/**
 * Renders, packages and validates every requested platform without touching a file system, for browsers and
 * workers. Returns the build report, packaged files and a ZIP of those files.
 */
export const buildIconsInMemory = Effect.fn('buildIconsInMemory')(function* (
  options: InMemoryBuildOptions,
): Effect.fn.Return<InMemoryBuildResult, RecipeError | RenderError | PackageError> {
  const { resolved } = options;
  const targets = yield* selectTargets(resolved, options.targets);
  const session =
    options.session ?? createRendererSession(options.imageEngine ?? createBrowserImageEngine(), options.renderer);
  const { files, manifest, warnings } = yield* packageIcons(
    resolved,
    session,
    targets,
    getFileName(resolved.sourcePath),
  );

  const all = new Map([...files].toSorted(([a], [b]) => a.localeCompare(b)));
  const zip = zipSync(Object.fromEntries(all), { level: 6 });
  return { manifest, files: all, zip, warnings };
});

/** The recipe path in the manifest, as if the ZIP were extracted beside the recipe. */
function getFileName(sourcePath: string) {
  return sourcePath.slice(Math.max(sourcePath.lastIndexOf('/'), sourcePath.lastIndexOf('\\')) + 1);
}
