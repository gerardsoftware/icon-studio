import { isFallbackWarning, resolveRecipeFromMemory, validateResolvedRecipe } from '@icon-studio/core/browser';
import type { ResolvedRecipe, ValidationIssue, ValidationReport } from '@icon-studio/core/browser';
import { Effect, Result } from 'effect';

import { describeError } from '#engine/protocol';
import { renderConfigText } from '#studio/state';
import type { StudioState } from '#studio/state';

export type RecipeCheck =
  | { readonly ok: true; readonly report: ValidationReport; readonly resolved: ResolvedRecipe }
  | { readonly ok: false; readonly message: string; readonly issues: ReadonlyArray<ValidationIssue> };

/** Resolves the studio recipe as the build would and reports what each target will get, or why it fails. */
export async function checkRecipe(state: Pick<StudioState, 'config' | 'files'>): Promise<RecipeCheck> {
  const result = await Effect.runPromise(
    Effect.result(resolveRecipeFromMemory(renderConfigText(state.config), state.files)),
  );
  if (Result.isFailure(result)) {
    return { ok: false, ...describeError(result.failure) };
  }
  // The Build tab explains the fallback beside each affected assignment.
  const report = validateResolvedRecipe(result.success);
  return {
    ok: true,
    report: { ...report, warnings: report.warnings.filter((message) => !isFallbackWarning(message)) },
    resolved: result.success,
  };
}
