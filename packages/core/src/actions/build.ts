import path from 'node:path';

import { Effect } from 'effect';

import type { AssetError, IoError, PackageError, RecipeError, RenderError } from '#errors';
import { BuildManifestFileName } from '#packaging/build-manifest';
import type { BuildArtifact, BuildManifest } from '#packaging/build-manifest';
import { commitStagedOutput } from '#packaging/manifest';
import { loadAndResolveRecipe } from '#recipe/resolver';
import type { IconDefinition } from '#recipe/resolver';
import { decode, IconOutputSchema } from '#recipe/schema';
import type { TargetName, IconOutput } from '#recipe/schema';
import { DefaultOutputRoot, packageIcons, selectTargets } from './package.ts';
import type { RenderingOptions } from '#renderer/session';
import { withSession } from './session.ts';

export interface BuildResult {
  readonly outDir: string;
  /** Absolute path of the optional report, or null when disabled. */
  readonly manifestPath: string | null;
  readonly manifest: BuildManifest;
  /** Platform and custom files in path order, excluding the optional report and internal cache. */
  readonly files: ReadonlyArray<BuildArtifact>;
  readonly warnings: ReadonlyArray<string>;
}

export interface IconBuildOptions extends IconOutput, RenderingOptions {
  /** Platforms to build in addition to standalone exports. Defaults to every enabled target. */
  readonly only?: ReadonlyArray<TargetName>;
}

/**
 * Renders, packages and validates every requested platform, then commits the files and ownership cache
 * to `outDir` in one step. Identical renders and the `.icon` export run once however many targets need them.
 */
export const buildDefinition = Effect.fn('buildDefinition')(function* (
  definition: IconDefinition,
  options: IconBuildOptions = {},
): Effect.fn.Return<BuildResult, RecipeError | AssetError | IoError | RenderError | PackageError> {
  const { only, session: provided, renderer, ...output } = options;
  const overrides = yield* decode(IconOutputSchema, output, 'output.');
  const resolved = yield* loadAndResolveRecipe(definition);
  const defaults = resolved.config.output;
  const outDir =
    overrides.dir === undefined
      ? path.resolve(resolved.baseDir, defaults?.dir ?? DefaultOutputRoot)
      : path.resolve(overrides.dir);
  const settings = { ...defaults, ...overrides, targets: { ...defaults?.targets, ...overrides.targets } };
  const targets = yield* selectTargets(resolved, only, settings);
  const recipePath =
    resolved.sourcePath === '<inline>'
      ? resolved.sourcePath
      : path.relative(outDir, resolved.sourcePath).split(path.sep).join('/');

  return yield* withSession({ session: provided, renderer }, (session) =>
    Effect.gen(function* () {
      const { files, manifest, warnings } = yield* packageIcons(resolved, session, targets, recipePath, settings);
      yield* commitStagedOutput(outDir, files);
      return {
        outDir,
        manifestPath: settings.manifest ? path.join(outDir, BuildManifestFileName) : null,
        manifest,
        files: manifest.artifacts,
        warnings,
      };
    }),
  );
});
