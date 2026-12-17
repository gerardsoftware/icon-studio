import { hasEmbeddedRaster } from '#packaging/web';
import { hasDarkDesign, selectTargetDesign } from '#recipe/variants';
import type { ResolvedRecipe } from '#recipe/resolve';
import { groupLayers } from '#recipe/write-document';
import { AllTargets } from '#recipe/schema';
import type { EnclosurePolicy, TargetName } from '#recipe/schema';
import { composeVectorFavicon, deriveMonochromeSvg } from '#recipe/svg';
import { isTargetEnabled, planTarget } from '#recipe/target';

export interface TargetSummary {
  readonly target: TargetName;
  readonly enabled: boolean;
  readonly enclosure: EnclosurePolicy;
}

export interface ValidationReport {
  readonly recipePath: string;
  readonly iconName: string | null;
  /** Layer and group names, top to bottom, with dotted recipe paths. */
  readonly layers: ReadonlyArray<{
    readonly path: string;
    readonly name: string | null;
    readonly type: 'layer' | 'group';
  }>;
  readonly targets: ReadonlyArray<TargetSummary>;
  /** Standalone files requested by the recipe, relative to the output directory. */
  readonly exports: ReadonlyArray<string>;
  readonly favicon: {
    /** `asset` when `assets.favicon` is set, otherwise the SVG is composed from the recipe. */
    readonly source: 'asset' | 'composed';
    /** False when the SVG embeds a raster image, which fails the favicon build. */
    readonly vector: boolean;
    /** The generated SVG approximates glass with vector filters and masks. */
    readonly glass: boolean;
  };
  /** Whether a monochrome silhouette is available for Android themed icons. */
  readonly monochrome: { readonly enabled: boolean; readonly ready: boolean };
  readonly warnings: ReadonlyArray<string>;
}

/**
 * Checks a resolved recipe without rendering: target overrides, the vector favicon and the monochrome silhouette.
 * Reports anything that only degrades output.
 */
export function validateResolvedRecipe(resolved: ResolvedRecipe): ValidationReport {
  const plans = AllTargets.map((target) => {
    const fullBleed = target === 'ios' || target === 'android';
    const plan = planTarget(resolved, target, { enclosure: fullBleed ? 'square' : undefined });
    const warnings = [...plan.warnings];
    if (target === 'pwa') {
      for (const slot of ['maskable', 'appleTouch'] as const) {
        warnings.push(...planTarget(resolved, target, { slot, enclosure: 'square' }).warnings);
      }
    }
    if (target === 'macos') {
      warnings.push(...planTarget(resolved, target, { requirePlate: true }).warnings);
    }
    if ((target === 'ios' || target === 'macos') && hasDarkDesign(resolved, target)) {
      warnings.push(...planTarget(resolved, target, { slot: 'dark', requirePlate: true }).warnings);
    }
    return { target, plan, warnings };
  });
  const web = selectTargetDesign(resolved, 'web');
  const mono = selectTargetDesign(resolved, 'android', 'monochrome');
  const favicon = composeVectorFavicon(resolved);
  const monochrome = deriveMonochromeSvg(resolved);
  const vector = !favicon.omittedRaster && !hasEmbeddedRaster(favicon.svg);
  const faviconWarnings = vector
    ? favicon.warnings
    : web.assets.favicon
      ? ['web/favicon.svg contains a raster image. Choose a vector SVG before exporting.']
      : ['Raster artwork exports as PNG and ICO favicons only.'];
  const warnings = [
    ...new Set([
      ...resolved.warnings,
      ...plans.flatMap(({ target, warnings }) => (isTargetEnabled(resolved.config, target) ? warnings : [])),
      ...(isTargetEnabled(resolved.config, 'web') ? faviconWarnings : []),
      ...(isTargetEnabled(resolved.config, 'android') ? monochrome.warnings : []),
    ]),
  ];
  interface Entry {
    readonly type?: 'layer' | 'group';
    readonly name?: string;
    readonly layers?: ReadonlyArray<Entry>;
  }
  const tree = groupLayers<Entry>(
    resolved.config.recipe.layers ?? [],
    resolved.config.layerGroups,
    (_id, name, layers) => ({ name, type: 'group', layers }),
  );
  const layers: Array<ValidationReport['layers'][number]> = [];
  function visit(entries: ReadonlyArray<Entry>, prefix: string) {
    for (const [i, entry] of entries.entries()) {
      const path = `${prefix}layers.${i}`;
      layers.push({ path, name: entry.name ?? null, type: entry.type ?? 'layer' });
      if (entry.layers) {
        visit(entry.layers, path + '.');
      }
    }
  }
  visit(tree, '');
  return {
    recipePath: resolved.sourcePath,
    iconName: resolved.config.recipe.name ?? null,
    exports: resolved.config.output?.exports?.map((item) => item.file) ?? [],
    layers,
    targets: plans.map(({ target, plan }) => ({
      target,
      enabled: isTargetEnabled(resolved.config, target),
      enclosure: plan.enclosure,
    })),
    favicon: {
      source: web.assets.favicon ? 'asset' : 'composed',
      vector,
      glass: vector && favicon.glass === true,
    },
    monochrome: { enabled: mono.config.androidThemed !== 'off', ready: monochrome.svg !== null },
    warnings,
  };
}
