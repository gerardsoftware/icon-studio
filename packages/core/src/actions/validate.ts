import { Effect } from 'effect';

import { RecipeError } from '#errors';
import type { AssetError, IoError } from '#errors';
import { composeCustomSvg } from '#packaging/custom';
import { loadAndResolveRecipe } from '#recipe/resolver';
import { selectTargets } from './package.ts';
import { validateResolvedRecipe } from './validation.ts';
import type { ValidationReport } from './validation.ts';

export interface ValidateOptions {
  readonly recipePath: string;
}

/**
 * Checks a recipe and every file it references without rendering: schema, assets, target overrides, the
 * vector exports and the monochrome silhouette. Fails on errors and reports anything that only degrades output.
 */
export const validateIcon = Effect.fn('validateIcon')(function* (
  options: ValidateOptions,
): Effect.fn.Return<ValidationReport, RecipeError | AssetError | IoError> {
  const resolved = yield* loadAndResolveRecipe(options.recipePath);
  yield* selectTargets(resolved, undefined);
  const report = validateResolvedRecipe(resolved);
  const warnings = new Set(report.warnings);
  for (const [index, item] of (resolved.config.output?.exports ?? []).entries()) {
    if (item.file.endsWith('.svg')) {
      const path = `output.exports.${index}.file`;
      const vector = yield* composeCustomSvg(resolved, item).pipe(
        Effect.mapError(
          ({ message }) =>
            new RecipeError({
              message: `${path}: ${message}`,
              filePath: resolved.sourcePath,
              issues: [{ path, message, code: 'raster_in_svg' }],
            }),
        ),
      );
      for (const message of vector.warnings) {
        warnings.add(message);
      }
    }
  }
  return { ...report, warnings: [...warnings] };
});
