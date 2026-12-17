import { Effect } from 'effect';

import { PackageError } from '#errors';
import type { RenderError } from '#errors';
import { deriveRenderVariant } from '#recipe/resolve';
import type { ResolvedRecipe } from '#recipe/resolve';
import { selectVariant } from '#recipe/variants';
import type { IconOutput } from '#recipe/schema';
import { composeVectorFavicon } from '#recipe/svg';
import type { BuildContext } from './context.ts';
import { MasterSize, createPngFile, createTextFile } from './files.ts';
import type { PackagerResult } from './types.ts';
import { hasEmbeddedRaster } from './web.ts';

type CustomExport = NonNullable<IconOutput['exports']>[number];

/** Reuse the web composition path without inheriting platform-specific artwork or overrides. */
function exportSource(resolved: ResolvedRecipe, item: CustomExport): ResolvedRecipe {
  const source = selectVariant(resolved, item.variant);
  const { favicon: _favicon, ...assets } = source.assets;
  return { ...source, assets, config: { ...source.config, targets: undefined }, targetBackgrounds: {} };
}

/** Validate the actual vector composition, including the chosen design and visible layers. */
export const composeCustomSvg = Effect.fn('composeCustomSvg')(function* (resolved: ResolvedRecipe, item: CustomExport) {
  const vector = composeVectorFavicon(exportSource(resolved, item), item.size, 'default');
  if (vector.omittedRaster || hasEmbeddedRaster(vector.svg)) {
    return yield* Effect.fail(
      new PackageError({
        target: 'custom',
        message: `${item.file}: SVG requires vector artwork. Replace the raster image or export a PNG.`,
      }),
    );
  }
  return { svg: vector.svg, warnings: vector.warnings.map((message) => message.replace(/^favicon:/, item.file + ':')) };
});

/** Package one explicitly named file without creating a platform folder or a favicon set. */
export const packageCustom = Effect.fn('packageCustom')(function* (
  ctx: BuildContext,
  item: CustomExport,
): Effect.fn.Return<PackagerResult, PackageError | RenderError> {
  const { file, size = MasterSize } = item;
  if (file.endsWith('.svg')) {
    const vector = yield* composeCustomSvg(ctx.resolved, item);
    return { files: [createTextFile(file, 'custom', 'svg', vector.svg)], warnings: vector.warnings };
  }

  const variant = deriveRenderVariant(exportSource(ctx.resolved, item), {
    size: Math.max(MasterSize, size),
    design: 'default',
  });
  const master = yield* ctx.renderVariant(variant);
  const png = variant.size === size ? master : yield* ctx.images.downsamplePng(master, size, { alpha: 'preserve' });
  return { files: [createPngFile(file, 'custom', png, size, 'preserve')], warnings: [] };
});
