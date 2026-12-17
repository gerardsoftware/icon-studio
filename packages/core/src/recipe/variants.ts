import { backgroundAlpha } from './color.ts';
import { RecipeError } from '#errors';
import type { ResolvedRecipe } from './resolve.ts';
import type { TargetName } from './schema.ts';

export type VariantSlot = 'standard' | 'maskable' | 'appleTouch' | 'dark' | 'monochrome';

/** CLI and build overrides arrive after the document's references have been checked. */
export function colorVariantError(resolved: ResolvedRecipe, id: string, path: string) {
  if (id === 'default') {
    return;
  }
  const variants = resolved.config.variants;
  const choice = variants && Object.hasOwn(variants, id) ? variants[id] : undefined;
  if (choice?.design && choice.type !== 'monochrome') {
    return;
  }
  const message = choice
    ? `"${id}" is a monochrome variant. Use it in targets.android.monochrome.`
    : `Unknown variant "${id}". Choose default or a named color variant.`;
  return new RecipeError({
    message: `${path}: ${message}`,
    filePath: resolved.sourcePath,
    issues: [{ path, message, code: choice ? 'invalid_variant_type' : 'unknown_variant' }],
  });
}

/** Select an authored design once. Target geometry is applied after this step. */
export function selectVariant(resolved: ResolvedRecipe, id = 'default'): ResolvedRecipe {
  const error = colorVariantError(resolved, id, 'variant');
  if (error) {
    throw error;
  }
  if (!resolved.config.variants) {
    return resolved;
  }
  const design = resolved.config.variants[id]?.design;
  const source = resolved.variants?.[id];
  const inherit = design && !design.fallback && !design.assets?.fallback && design.overrides?.background !== false;
  const useDefault = inherit && backgroundAlpha(resolved.recipe.background) === 'opaque';
  const fallback = inherit ? (useDefault ? resolved.recipe.background : resolved.config.fallback) : design?.fallback;
  const fallbackAsset = inherit
    ? useDefault
      ? resolved.assets.background
      : resolved.assets.fallback
    : source?.assets.fallback;
  return {
    ...resolved,
    ...source,
    ...(source && { assets: { ...source.assets, fallback: fallbackAsset } }),
    variants: undefined,
    dark: undefined,
    config: {
      ...resolved.config,
      recipe: design?.recipe ?? resolved.config.recipe,
      assets: design ? design.assets : resolved.config.assets,
      fallback: design ? fallback : resolved.config.fallback,
      variants: undefined,
      dark: undefined,
      androidThemed: 'off',
      monoLayers: undefined,
    },
  };
}

/** Each PWA file can override the platform assignment. Apple Dark and Android Mono are opt-in. */
export function selectTargetDesign(resolved: ResolvedRecipe, target?: TargetName, slot?: VariantSlot): ResolvedRecipe {
  const settings = target && resolved.config.targets?.[target];
  if (!resolved.config.variants) {
    return slot === 'dark' && settings?.dark !== 'default' ? selectDarkDesign(resolved) : resolved;
  }
  const selectedSlot = slot ?? (target === 'pwa' ? 'standard' : undefined);
  const id = selectedSlot && settings?.[selectedSlot];
  if (slot === 'monochrome') {
    const choice = id && resolved.config.variants[id];
    const source = selectVariant(resolved);
    return choice
      ? { ...source, config: { ...source.config, androidThemed: 'logo', monoLayers: choice.monoLayers ?? [] } }
      : source;
  }
  return selectVariant(resolved, id ?? settings?.variant);
}

export function hasDarkDesign(resolved: ResolvedRecipe, target?: TargetName) {
  return Boolean((target && resolved.config.targets?.[target]?.dark) || (!resolved.config.variants && resolved.dark));
}

/** Selects the authored Dark design, or keeps Default when Dark is absent. */
export function selectDarkDesign(resolved: ResolvedRecipe): ResolvedRecipe {
  if (!resolved.dark || !resolved.config.dark) {
    return resolved;
  }
  const { schemaVersion, dark } = resolved.config;
  return {
    ...resolved,
    ...resolved.dark,
    config: {
      schemaVersion,
      layerGroups: resolved.config.layerGroups,
      fallback: dark.fallback ?? resolved.recipe.background,
      targets: resolved.config.targets,
      recipe: dark.recipe,
      ...(dark.assets && { assets: dark.assets }),
    },
  };
}
