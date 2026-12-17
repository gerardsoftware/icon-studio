import { canonicalColor, backgroundAlpha, getBackgroundColors, listSvgStyles } from '@icon-studio/core/browser';
import type { IconConfigV1, ImageLayerSpec, NativeRecipe } from '@icon-studio/core/browser';
import { formatColor, parseColor } from '@ui-sdk/core/color';

import type { StudioAction, StudioState } from '#studio/state';

export type ColorVariable = NonNullable<IconConfigV1['colorVariables']>[number];
export type ColorBinding = ColorVariable['bindings'][number];
export type ColorAction =
  | { readonly type: 'add-variable'; readonly name: string; readonly color: string }
  | { readonly type: 'update-variable'; readonly index: number; readonly name?: string; readonly color?: string }
  | { readonly type: 'delete-variable'; readonly index: number }
  | {
      readonly type: 'set-color';
      readonly target: ColorBinding;
      readonly color: string;
      readonly variable?: number;
      readonly svg?: string;
    }
  | {
      readonly type: 'set-stroke-width';
      readonly layer: number;
      readonly index: number;
      readonly width: number;
      readonly svg: string;
    };

export function sameBinding(a: ColorBinding, b: ColorBinding) {
  return (
    !!a.fallback === !!b.fallback &&
    a.design === b.design &&
    a.layer === b.layer &&
    a.child === b.child &&
    a.slot === b.slot &&
    a.index === b.index
  );
}

function updateSvg(svg: string, index: number, value: string | number) {
  const field = listSvgStyles(svg)[index];
  if (!field) {
    return svg;
  }
  let replacement: string;
  if (typeof value === 'number') {
    if (field.property !== 'stroke-width' || !Number.isFinite(value) || value < 0) {
      return svg;
    }
    replacement = String(value) + (field.value.endsWith('px') ? 'px' : '');
  } else {
    if (
      field.property === 'stroke-width' ||
      (value !== 'transparent' && !/^#[a-f0-9]{6}(?:[a-f0-9]{2})?$/i.test(value))
    ) {
      return svg;
    }
    replacement = canonicalColor(value);
  }
  if (field.implicit) {
    return svg.slice(0, field.start) + ` ${field.property}="${replacement}"` + svg.slice(field.start);
  }
  return svg.slice(0, field.start) + replacement + svg.slice(field.start + field.value.length);
}

/** Edit the literal color too, so the exported native recipe needs no knowledge of variables. */
function paint(recipe: NativeRecipe, target: ColorBinding, color: string, svg?: string): NativeRecipe {
  const { layer, slot, index } = target;
  if (slot === 'background-stop') {
    const background = recipe.background;
    if (!background || !('stops' in background) || index === undefined || !background.stops[index]) {
      return recipe;
    }
    const stops = background.stops.with(index, { ...background.stops[index], color });
    return { ...recipe, background: { ...background, stops } };
  }
  if (slot === 'background' || slot === 'top' || slot === 'bottom') {
    const [first, last] = getBackgroundColors(recipe.background);
    const topColor = parseColor(first);
    const bottomColor = parseColor(last);
    const top = topColor ? formatColor(topColor, 'hex').toUpperCase() : first;
    const bottom = bottomColor ? formatColor(bottomColor, 'hex').toUpperCase() : last;
    return { ...recipe, background: { colors: [slot === 'bottom' ? top : color, slot === 'top' ? bottom : color] } };
  }
  if (layer === undefined || !recipe.layers) {
    return recipe;
  }
  const item = recipe.layers[layer];
  const children = item?.type === 'group' ? item.layers : undefined;
  const image = target.child === undefined ? item : children?.[target.child];
  if (!image || image.type === 'group') {
    return recipe;
  }
  const update = (edited: ImageLayerSpec) => {
    const next =
      children && target.child !== undefined && item?.type === 'group'
        ? { ...item, layers: children.with(target.child, edited) }
        : edited;
    return { ...recipe, layers: recipe.layers?.with(layer, next) };
  };
  const { fill, src } = image;
  if (slot === 'fill' && fill?.type === 'solid') {
    return update({ ...image, fill: { ...fill, color } });
  }
  if (slot === 'stop' && fill?.type === 'gradient' && index !== undefined && fill.stops[index]) {
    const stops = fill.stops.with(index, { ...fill.stops[index], color });
    return update({ ...image, fill: { ...fill, stops } });
  }
  const markup = src?.trimStart().startsWith('<') ? src : svg;
  if (slot === 'svg' && markup && index !== undefined) {
    return update({ ...image, src: updateSvg(markup, index, color) });
  }
  return recipe;
}

export function defaultFallback(config: IconConfigV1, variant: boolean): NonNullable<NativeRecipe['background']> {
  const white = { colors: ['#FFFFFF', '#FFFFFF'] } as const;
  if (!variant) {
    return white;
  }
  return backgroundAlpha(config.recipe.background) === 'opaque'
    ? (config.recipe.background ?? white)
    : (config.fallback ?? white);
}

function applyColor(config: IconConfigV1, target: ColorBinding, color: string, svg?: string): IconConfigV1 {
  const dark = target.design === 'dark';
  const design = dark ? config.dark : config;
  if (!design) {
    return config;
  }
  const assets =
    target.layer === undefined && design.assets
      ? { ...design.assets, [target.fallback ? 'fallback' : 'background']: undefined }
      : design.assets;
  const changes = target.fallback
    ? { fallback: paint({ background: design.fallback ?? defaultFallback(config, dark) }, target, color).background }
    : { recipe: paint(design.recipe, target, color, svg) };
  return dark ? { ...config, dark: { ...design, ...changes, assets } } : { ...config, ...changes, assets };
}

export function editColors(state: StudioState, action: ColorAction): StudioState {
  let config = state.config;
  const variables = config.colorVariables ?? [];
  let next: ReadonlyArray<ColorVariable>;
  switch (action.type) {
    case 'add-variable': {
      next = [...variables, { name: action.name, color: action.color, bindings: [] }];
      break;
    }
    case 'delete-variable': {
      next = variables.toSpliced(action.index, 1);
      break;
    }
    case 'update-variable': {
      const variable = variables[action.index];
      if (!variable) {
        return state;
      }
      const color = action.color ?? variable.color;
      next = variables.with(action.index, { ...variable, name: action.name ?? variable.name, color });
      if (color !== variable.color) {
        for (const target of variable.bindings) {
          config = applyColor(config, target, color);
        }
      }
      break;
    }
    case 'set-color': {
      const { target, variable } = action;
      const color = variable === undefined ? action.color : (variables[variable]?.color ?? action.color);
      config = applyColor(config, target, color, action.svg);
      next = variables.map((item, i) => {
        const others = item.bindings.filter((binding) => !sameBinding(binding, target));
        return { ...item, bindings: i === variable ? [...others, target] : others };
      });
      break;
    }
    case 'set-stroke-width': {
      const design = state.design === 'dark' ? config.dark : config;
      const layers = design?.recipe.layers;
      const layer = layers?.[action.layer];
      if (!design || !layers || !layer || layer.type === 'group') {
        return state;
      }
      const svg = layer.src?.trimStart().startsWith('<') ? layer.src : action.svg;
      const src = updateSvg(svg, action.index, action.width);
      const recipe = { ...design.recipe, layers: layers.with(action.layer, { ...layer, src }) };
      return {
        ...state,
        config:
          state.design === 'dark' ? { ...state.config, dark: { ...design, recipe } } : { ...state.config, recipe },
      };
    }
  }
  return {
    ...state,
    config: {
      ...config,
      colorVariables: next.length ? next : undefined,
    },
  };
}

// When first editing an inherited gradient, keep links on stops the user didn't edit.
export function forkBackgroundBindings(state: StudioState, action: StudioAction): StudioState {
  const { config } = state;
  if (state.design !== 'dark' || !config.colorVariables || !config.dark) {
    return state;
  }
  const editingColor =
    action.type === 'set-color' && action.target.design === 'dark' && action.target.layer === undefined;
  const editingGradient = action.type === 'set-background' && action.stopSources;
  if (!editingColor && !editingGradient) {
    return state;
  }
  const fallback = action.type === 'set-background' ? action.fallback : action.target.fallback;
  const linked = fallback
    ? !config.dark.fallback && !config.dark.assets?.fallback
    : config.dark.overrides?.background === false;
  if (!linked) {
    return state;
  }
  const sourceFallback = !!fallback && backgroundAlpha(config.recipe.background) !== 'opaque';
  const colorVariables = config.colorVariables.map((variable) => ({
    ...variable,
    bindings: variable.bindings.flatMap((binding) =>
      binding.design === 'default' && binding.layer === undefined && !!binding.fallback === sourceFallback
        ? [binding, { ...binding, fallback, design: 'dark' as const }]
        : [binding],
    ),
  }));
  return { ...state, config: { ...config, colorVariables } };
}

/** Structural edits move the links together with their layers. A replacement drops only source-specific links. */
export function trackBindings(previous: StudioState, next: StudioState, action: StudioAction): StudioState {
  const variables = previous.config.colorVariables;
  if (!variables || next.config.colorVariables !== variables) {
    return next;
  }
  const design =
    action.type === 'set-background' && action.design ? action.design : previous.design === 'dark' ? 'dark' : 'default';
  const before = previous.config.recipe.layers ?? [];
  const after = next.config.recipe.layers ?? [];
  if (
    before.length === after.length &&
    action.type !== 'move-layer' &&
    action.type !== 'set-background' &&
    action.type !== 'inherit-background' &&
    action.type !== 'reset-fallback' &&
    action.type !== 'inherit-property' &&
    action.type !== 'reset-property' &&
    action.type !== 'replace-image' &&
    !(action.type === 'update-layer' && 'fill' in action.patch)
  ) {
    return next;
  }
  function remap(binding: ColorBinding): ReadonlyArray<ColorBinding> {
    const { layer, slot } = binding;
    if (layer === undefined && action.type === 'set-background' && !!action.fallback !== !!binding.fallback) {
      return [binding];
    }
    if (action.type === 'reset-fallback' && binding.fallback && binding.design === design && layer === undefined) {
      return [];
    }
    if (binding.design === 'dark' && action.type === 'inherit-background' && layer === undefined) {
      return [];
    }
    if (
      ((action.type === 'inherit-property' && binding.design === 'dark') ||
        (action.type === 'reset-property' && binding.design === 'default')) &&
      action.index === layer
    ) {
      if (slot === 'svg' && (action.property === 'src' || action.property === 'svg.' + binding.index)) {
        return [];
      }
      if (slot !== 'svg' && (action.property === 'fill' || action.property === 'stop.' + binding.index)) {
        return [];
      }
    }
    if (action.type === 'set-background' && binding.design === design && layer === undefined && action.stopSources) {
      const source = slot === 'top' ? 0 : slot === 'bottom' ? 1 : binding.index;
      const index = source === undefined ? -1 : action.stopSources.indexOf(source);
      return index < 0 ? [] : [{ ...binding, slot: 'background-stop', index }];
    }
    if (
      action.type === 'update-layer' &&
      'fill' in action.patch &&
      layer === action.index &&
      slot === 'stop' &&
      binding.index !== undefined
    ) {
      const inherits =
        design === 'default' &&
        binding.design === 'dark' &&
        !previous.config.dark?.overrides?.layers[layer]?.includes('fill');
      if (binding.design === design || inherits) {
        const index = action.stopSources?.indexOf(binding.index) ?? -1;
        return index < 0 ? [] : [{ ...binding, index }];
      }
    }
    if (binding.design !== design && before.length === after.length && action.type !== 'move-layer') {
      return [binding];
    }
    if (layer === undefined) {
      return action.type === 'set-background' ? [] : [binding];
    }
    if (action.type === 'replace-image' && layer === action.index && slot === 'svg') {
      return [];
    }
    if (action.type === 'update-layer' && layer === action.index && 'fill' in action.patch && slot !== 'svg') {
      return [];
    }
    if (before === after || (before.length === after.length && action.type !== 'move-layer')) {
      return [binding];
    }
    const source = before[layer];
    const position = source ? after.indexOf(source) : -1;
    if (position < 0) {
      return [];
    }
    const moved = { ...binding, layer: position };
    return action.type === 'duplicate-layer' && layer === action.index ? [moved, binding] : [moved];
  }
  const colorVariables = variables.map((variable) => ({ ...variable, bindings: variable.bindings.flatMap(remap) }));
  return { ...next, config: { ...next.config, colorVariables } };
}
