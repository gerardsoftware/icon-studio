import { canonicalJson } from './encoding.ts';
import type { LayerAsset, ResolvedRecipe } from './resolve.ts';
import type {
  AppearanceMode,
  BackgroundSpec,
  EnclosurePolicy,
  GlassSpec,
  IconConfigV1,
  ImageLayerSpec,
  LayerOverride,
  LayerSpec,
  TargetName,
  TargetOverride,
} from './schema.ts';
import { backgroundAlpha } from './color.ts';
import { compositePlate } from './svg.ts';
import type { ValidatedSvg } from './svg.ts';
import { selectTargetDesign } from './variants.ts';
import type { VariantSlot } from './variants.ts';

/** A layer position in Liquid Composer units: `scale` is a percentage of the canvas, `x`/`y` offsets in percent. */
export interface ImageBox {
  readonly rotation?: number;
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/** The plate under the foreground: an SVG asset, the recipe-style gradient, or nothing. */
export type PlatePlan =
  | { readonly kind: 'svg'; readonly svg: ValidatedSvg }
  | { readonly kind: 'synthesized' }
  | { readonly kind: 'none' };

/** A recipe with one target's overrides applied, ready to render or compose. */
export interface TargetPlan {
  readonly target: TargetName | undefined;
  readonly appearance: AppearanceMode;
  readonly enclosure: EnclosurePolicy;
  readonly flat: boolean;
  /** The background spec the plate uses when it is synthesized. */
  readonly background: BackgroundSpec | undefined;
  readonly plate: PlatePlan;
  /** Layers top to bottom, with overrides, padding and foreground scale applied and every layout explicit. */
  readonly layers: ReadonlyArray<LayerSpec>;
  readonly warnings: ReadonlyArray<string>;
}

export interface PlanOptions {
  /** Mono shares global Android sizing, but has its own visibility and layout overrides. */
  readonly monoLayers?: IconConfigV1['monoLayers'];
  readonly appearance?: AppearanceMode;
  readonly enclosure?: EnclosurePolicy;
  /** Native Apple bundles and full-bleed platform assets need the recipe's fallback plate. */
  readonly requirePlate?: boolean;
  readonly slot?: VariantSlot;
  readonly disableRefractionAndBlur?: boolean;
  /**
   * Android adaptive layers use this as their base scale before target adjustments. Other targets
   * use it as a fallback when neither foreground scale nor padding is set.
   */
  readonly defaultForegroundScale?: number;
  /** When false, plans only the background plate, such as an Android adaptive background. Defaults to true. */
  readonly includeLayers?: boolean;
}

// Liquid Composer's defaults for the glass values that `materialIntensity` scales.
const DefaultShadow = 50;
const DefaultBlur = 50;
const DefaultRefraction = 50;
const DefaultSpecularIntensity = 100;
// Liquid Composer's scale for a layer without an image.
const DefaultShapeScale = 80;

const FallbackWarning = 'using the fallback background because this output requires an opaque icon.';

export function isFallbackWarning(message: string) {
  return message.endsWith(FallbackWarning);
}

export function isTargetEnabled(config: IconConfigV1, target: TargetName): boolean {
  return config.targets?.[target]?.enabled !== false;
}

export function resolveTargetOverride(config: IconConfigV1, target?: TargetName): TargetOverride {
  return target ? (config.targets?.[target] ?? {}) : {};
}

/** Applies a target's overrides to the resolved recipe. Without a target, plans the recipe as written. */
export function planTarget(sourceRecipe: ResolvedRecipe, target?: TargetName, options: PlanOptions = {}): TargetPlan {
  const resolved = selectTargetDesign(sourceRecipe, target, options.slot);
  const override = resolveTargetOverride(resolved.config, target);
  const recipe = resolved.recipe;
  const label = target ?? 'recipe';
  const warnings: Array<string> = [];

  const appearance = options.appearance ?? override.appearance ?? recipe.appearance ?? 'default';
  const requirePlate =
    options.requirePlate ??
    (options.enclosure !== 'transparent' &&
      (target === 'ios' ||
        target === 'android' ||
        (target === 'pwa' &&
          (options.slot === 'maskable' ||
            options.slot === 'appleTouch' ||
            (options.slot === undefined && options.enclosure === 'square')))));
  const base =
    override.background && override.background !== 'transparent' && !('src' in override.background)
      ? override.background
      : recipe.background;
  const alpha = resolved.assets.background && !override.background ? 'opaque' : backgroundAlpha(base);
  const composite = requirePlate && alpha !== 'opaque';
  if (composite) {
    const name = options.slot === 'appleTouch' ? 'Apple Touch' : options.slot === 'maskable' ? 'PWA maskable' : label;
    warnings.push(`${name}: ${FallbackWarning}`);
  }
  const transparent =
    !requirePlate &&
    (options.enclosure === 'transparent' ||
      (options.enclosure === undefined && override.enclosure === 'transparent') ||
      override.background === 'transparent' ||
      alpha === 'clear');
  const shape = options.enclosure ?? override.enclosure;
  const enclosure = transparent ? 'transparent' : !shape || shape === 'transparent' ? 'squircle' : shape;
  // A launcher crops a fixed viewport from a larger layer. A user scale of 1 must preserve its inset.
  const effectiveScale =
    target === 'android'
      ? (options.defaultForegroundScale ?? 1) * getForegroundScale(override)
      : getForegroundScale(override, options.defaultForegroundScale);
  const material = override.effects === 'none' ? 0 : override.materialIntensity;
  const intensity = material === undefined ? undefined : material / 100;
  const foreground = options.monoLayers ? undefined : override.foreground;
  const overrides = options.monoLayers ? {} : (override.layerOverrides ?? {});

  const white: BackgroundSpec = { colors: ['#FFFFFF', '#FFFFFF'] };
  const fallback = resolved.config.fallback ?? white;
  const background = composite ? (backgroundAlpha(fallback) === 'opaque' ? fallback : white) : base;
  const plate = ((): PlatePlan => {
    if (composite && (alpha === 'partial' || resolved.assets.fallback || background !== fallback)) {
      return {
        kind: 'svg',
        svg: compositePlate(fallback, resolved.assets.fallback, alpha === 'partial' ? base : undefined),
      };
    }
    if (transparent) {
      return { kind: 'none' };
    }
    const selected = override.background === 'transparent' ? undefined : override.background;
    if (selected && 'src' in selected) {
      const svg = target && resolved.targetBackgrounds[target];
      return svg ? { kind: 'svg', svg } : { kind: 'synthesized' };
    }
    if (selected) {
      return { kind: 'synthesized' };
    }
    return resolved.assets.background ? { kind: 'svg', svg: resolved.assets.background } : { kind: 'synthesized' };
  })();

  let removedEffects = false;
  const planImage = (layer: ImageLayerSpec, path: string, groupVisible = true): ImageLayerSpec => {
    const layerOverride = findOverride(overrides, layer.name);
    const merged = applyOverride(layer, layerOverride);
    const asset = resolved.layerAssets[path];
    const box = getImageBox(merged, asset);
    const scaled = {
      ...box,
      scale: clamp(box.scale * effectiveScale, 1, 400),
      x: clamp(box.x * effectiveScale, -512, 512),
      y: clamp(box.y * effectiveScale, -512, 512),
    };
    const material = merged.liquidGlass;
    if (
      options.disableRefractionAndBlur &&
      intensity !== 0 &&
      groupVisible &&
      merged.visible !== false &&
      material?.enabled !== false &&
      (material?.refraction?.enabled || material?.blur?.enabled)
    ) {
      removedEffects = true;
    }
    const glass = adjustGlass(material, intensity, options.disableRefractionAndBlur === true);
    const image = { ...merged, layout: scaled, ...(glass && { liquidGlass: glass }) };
    if (foreground === 'original') {
      if (!image.src) {
        return image;
      }
      return { ...image, fill: { type: 'none' } };
    }
    return foreground ? { ...image, fill: foreground } : image;
  };

  const source = options.monoLayers ? applyMonoLayers(recipe.layers ?? [], options.monoLayers) : (recipe.layers ?? []);
  const layers = (options.includeLayers === false ? [] : source).map((layer, index): LayerSpec => {
    if (layer.type !== 'group') {
      return planImage(layer, `layers.${index}`);
    }
    const groupOverride = findOverride(overrides, layer.name);
    const groupVisible = groupOverride?.visible ?? layer.visible ?? true;
    return {
      ...layer,
      ...(groupOverride?.visible !== undefined && { visible: groupOverride.visible }),
      ...(groupOverride?.opacity !== undefined && { opacity: groupOverride.opacity }),
      ...(layer.layers && {
        layers: layer.layers.map((child, childIndex) =>
          planImage(child, `layers.${index}.layers.${childIndex}`, groupVisible),
        ),
      }),
    };
  });

  if (removedEffects) {
    warnings.push(`${label}: refraction and background blur are disabled for this render`);
  }
  return { target, appearance, enclosure, flat: intensity === 0, background, plate, layers, warnings };
}

/**
 * The factor applied to every layer layout for a target: its `padding` and `foregroundScale` when either is set,
 * otherwise `fallback` (1 when unset).
 */
export function getForegroundScale(override: TargetOverride, fallback = 1): number {
  if (override.padding === undefined && override.foregroundScale === undefined) {
    return fallback;
  }
  return (1 - (2 * (override.padding ?? 0)) / 100) * (override.foregroundScale ?? 1);
}

/** The layout Liquid Composer uses for a layer: its own values, else the defaults for its image. */
export function getImageBox(layer: ImageLayerSpec, asset: LayerAsset | undefined): ImageBox {
  return {
    ...(layer.layout?.rotation !== undefined && { rotation: layer.layout.rotation }),
    scale: layer.layout?.scale ?? asset?.defaultScale ?? DefaultShapeScale,
    x: layer.layout?.x ?? 0,
    y: layer.layout?.y ?? 0,
  };
}

export function applyMonoLayers(layers: ReadonlyArray<LayerSpec>, overrides: NonNullable<IconConfigV1['monoLayers']>) {
  return layers.map((layer, index): LayerSpec => {
    const patch = overrides[index];
    if (layer.type === 'group') {
      return patch?.visible === undefined ? layer : { ...layer, visible: patch.visible };
    }
    return applyOverride(layer, patch);
  });
}

function findOverride(overrides: Readonly<Record<string, LayerOverride>>, name: string | undefined) {
  if (name === undefined) {
    return undefined;
  }
  const trimmed = name.trim();
  return Object.entries(overrides).find(([key]) => key.trim() === trimmed)?.[1];
}

function applyOverride(layer: ImageLayerSpec, override: LayerOverride | undefined): ImageLayerSpec {
  if (!override) {
    return layer;
  }
  return {
    ...layer,
    ...(override.visible !== undefined && { visible: override.visible }),
    ...(override.opacity !== undefined && { opacity: override.opacity }),
    ...(override.layout && { layout: { ...layer.layout, ...override.layout } }),
    ...(override.liquidGlass && { liquidGlass: mergeGlass(layer.liquidGlass, override.liquidGlass) }),
  };
}

function mergeGlass(base: GlassSpec | undefined, patch: GlassSpec): GlassSpec {
  return {
    ...base,
    ...patch,
    ...((base?.blur ?? patch.blur) && { blur: { ...base?.blur, ...patch.blur } }),
    ...((base?.translucency ?? patch.translucency) && {
      translucency: { ...base?.translucency, ...patch.translucency },
    }),
    ...((base?.shadow ?? patch.shadow) && { shadow: { ...base?.shadow, ...patch.shadow } }),
    ...((base?.effects ?? patch.effects) && { effects: { ...base?.effects, ...patch.effects } }),
  };
}

function adjustGlass(glass: GlassSpec | undefined, intensity: number | undefined, disableRefractionAndBlur: boolean) {
  if (intensity === 0) {
    return { enabled: false };
  }
  if (intensity === undefined && !disableRefractionAndBlur) {
    return glass;
  }
  const scaled: GlassSpec =
    intensity === undefined
      ? { ...glass }
      : {
          ...glass,
          specularIntensity: clamp((glass?.specularIntensity ?? DefaultSpecularIntensity) * intensity, 0, 100),
          shadow: { ...glass?.shadow, value: clamp((glass?.shadow?.value ?? DefaultShadow) * intensity, 0, 200) },
          blur: { ...glass?.blur, value: clamp((glass?.blur?.value ?? DefaultBlur) * intensity, 0, 100) },
          translucency: { ...glass?.translucency, value: (glass?.translucency?.value ?? 50) * intensity },
          effects: { ...glass?.effects, refraction: (glass?.effects?.refraction ?? DefaultRefraction) * intensity },
        };
  if (!disableRefractionAndBlur) {
    return scaled;
  }
  return { ...scaled, refraction: { enabled: false }, blur: { ...scaled.blur, enabled: false } };
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value));
}

/** A material or blend override on a child can require separate glass passes. */
export function sharedGlassGroups(resolved: ResolvedRecipe, plan: TargetPlan) {
  const groups = new Map<
    number,
    { name: string; members: ReadonlyArray<ImageLayerSpec>; first: ImageLayerSpec; sameLayout: boolean }
  >();
  // A compatible outer folder consumes its whole range. Fall back to inner surfaces otherwise.
  const folders = resolved.config.layerGroups?.toSorted((a, b) => a.start - b.start || b.count - a.count);
  let next = 0;
  for (const { sharedGlass, start, count, name } of folders ?? []) {
    if (!sharedGlass || start < next) {
      continue;
    }
    const members = plan.layers.slice(start, start + count);
    if (!members.every((layer) => layer.type !== 'group')) {
      continue;
    }
    const visible = members.filter((layer) => layer.visible !== false);
    const first = visible[0];
    if (!first || visible.length < 2 || first.liquidGlass?.enabled === false) {
      continue;
    }
    const material = canonicalJson(first.liquidGlass ?? {});
    const compatible = members.every((layer, i) => {
      if (layer.visible === false) {
        return true;
      }
      const asset = resolved.layerAssets['layers.' + (start + i)];
      return (
        asset?.kind === 'svg' &&
        !/<style\b/i.test(asset.svg.inner) &&
        (layer.blendMode ?? 'normal') === 'normal' &&
        canonicalJson(layer.liquidGlass ?? {}) === material
      );
    });
    if (compatible) {
      const box = first.layout;
      const sameLayout = visible.every(
        ({ layout }) =>
          layout?.x === box?.x &&
          layout?.y === box?.y &&
          layout?.scale === box?.scale &&
          (layout?.rotation ?? 0) === (box?.rotation ?? 0),
      );
      groups.set(start, { name, members, first, sameLayout });
      next = start + count;
    }
  }
  return groups;
}
