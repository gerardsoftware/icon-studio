import { Effect } from 'effect';

import type { RenderError } from '#errors';
import { createImageOps } from '#image-engine';
import { canonicalJson, deriveRenderVariant } from '#recipe/resolve';
import type { RenderVariant, ResolvedRecipe } from '#recipe/resolve';
import type { TargetName } from '#recipe/schema';
import { applePlan } from '#renderer/apple-icon';
import { selectTargetDesign, hasDarkDesign } from '#recipe/variants';
import type { AppleIconBundle, XcodeCompatibility } from '#renderer/apple-icon';
import type { RendererSession } from '#renderer/session';
import type { PackagerContext, RenderedVariantRecord } from './types.ts';

export interface BuildContext extends PackagerContext {
  /** Renders an independently planned export through the same cache and records it in the build report. */
  readonly renderVariant: (variant: RenderVariant) => Effect.Effect<Uint8Array, RenderError>;
  /** Every distinct variant rendered so far, in request order. */
  readonly listVariants: () => ReadonlyArray<RenderedVariantRecord>;
  /** The strictest Xcode compatibility across all exported `.icon` bundles, or undefined if none exported. */
  readonly getAppleIconCompatibility: () =>
    | { readonly xcode: XcodeCompatibility; readonly features: ReadonlyArray<string> }
    | undefined;
  readonly listWarnings: () => ReadonlyArray<string>;
}

/** Creates the context packagers share: renders deduplicate by variant key and `.icon` exports share identical plans. */
export const createPackagerContext = Effect.fn('createPackagerContext')(function* (
  resolved: ResolvedRecipe,
  session: RendererSession,
) {
  const variants = new Map<string, RenderedVariantRecord>();
  const warnings = new Set<string>();
  const appleIconCache = new Map<string, AppleIconBundle>();

  const getAppleIcon = (target?: TargetName): Effect.Effect<AppleIconBundle, RenderError> =>
    Effect.gen(function* () {
      const inputs = (design: ResolvedRecipe) => {
        const { appearance, background, plate, layers, warnings } = applePlan(design, target);
        return {
          appearance,
          background,
          plate: plate.kind === 'svg' ? plate.svg.content : plate.kind,
          layers,
          warnings,
        };
      };
      const key = canonicalJson({
        name: resolved.recipe.name ?? 'Untitled',
        primary: inputs(selectTargetDesign(resolved, target)),
        dark: hasDarkDesign(resolved, target) ? inputs(selectTargetDesign(resolved, target, 'dark')) : null,
      });
      const cached = appleIconCache.get(key);
      if (cached) {
        return cached;
      }
      const bundle = yield* session.exportAppleIcon(resolved, target);
      appleIconCache.set(key, bundle);
      return bundle;
    });

  const renderVariant = (variant: RenderVariant): Effect.Effect<Uint8Array, RenderError> => {
    if (!variants.has(variant.variantKey)) {
      variants.set(variant.variantKey, {
        target: variant.target,
        size: variant.size,
        mode: variant.mode,
        enclosure: variant.enclosure,
        variantKey: variant.variantKey,
      });
    }
    return session.renderVariant(variant).pipe(
      Effect.map((image) => {
        for (const warning of image.warnings) {
          warnings.add(warning);
        }
        return image.png;
      }),
    );
  };

  const getAppleIconCompatibility = () => {
    if (appleIconCache.size === 0) {
      return undefined;
    }
    const bundles = [...appleIconCache.values()];
    const features = [...new Set(bundles.flatMap((bundle) => bundle.features))].toSorted();
    const xcode: XcodeCompatibility = bundles.some((bundle) => bundle.xcodeCompatibility === 'xcode-27+')
      ? 'xcode-27+'
      : 'xcode-26+';
    return { xcode, features };
  };

  const context: BuildContext = {
    resolved,
    render: (request) => renderVariant(deriveRenderVariant(resolved, request)),
    renderVariant,
    images: createImageOps(session.engine),
    getAppleIcon,
    listVariants: () => [...variants.values()],
    getAppleIconCompatibility,
    listWarnings: () => [...warnings],
  };
  return yield* Effect.succeed(context);
});
