import { buildDefinition } from '@icon-studio/core';
import type { BuildResult, IconBuildOptions, IconDefinition } from '@icon-studio/core';
import { Effect } from 'effect';

export { DefaultRenderer, LiquidGlassRenderer } from '@icon-studio/core';
export type {
  BuildArtifact,
  BuildManifest,
  BuildResult,
  IconDocument,
  IconDefinition,
  IconOutput,
  IconBuildOptions,
  IconRenderer,
  IconRenderOptions,
  ImageEngine,
  NativeRecipe,
  RendererInfo,
  TargetName,
} from '@icon-studio/core';

/** Build lazily. Spreading an icon copies its recipe fields without carrying over its build method. */
export function defineIcon<const T extends IconDefinition>(definition: T) {
  const icon = {
    ...definition,
    build(options?: IconBuildOptions): Promise<BuildResult> {
      return Effect.runPromise(buildDefinition(icon, options));
    },
  };
  Object.defineProperty(icon, 'build', { enumerable: false });
  return icon;
}
