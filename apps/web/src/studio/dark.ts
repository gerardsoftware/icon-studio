// The inspector uses the dark slot for the active color variant. Track explicit overrides
// separately because a custom value can intentionally match the current Default.
import { differences, materialize } from '#studio/layer-properties';
import type { IconConfigV1 } from '@icon-studio/core/browser';

import type { EditAction, StudioState } from '#studio/state';

type Dark = NonNullable<IconConfigV1['dark']>;
type Overrides = NonNullable<Dark['overrides']>;

export function darkEdit(state: StudioState, action: EditAction) {
  switch (action.type) {
    case 'reset-fallback':
      return state.design === 'dark';
    case 'set-background':
      return (action.design ?? state.design) === 'dark';
    case 'set-color':
      return action.target.design === 'dark';
    case 'override-property':
    case 'replace-image':
    case 'toggle-layer-visibility':
    case 'update-layer':
    case 'update-layout':
    case 'set-stroke-width':
    case 'update-glass':
    case 'set-glass-effect':
    case 'reset-glass-effects':
      return state.design === 'dark';
    default:
      return false;
  }
}

export function darkOverrides(config: IconConfigV1): Overrides {
  const { dark } = config;
  if (!dark) {
    return { background: false, layers: [] };
  }
  return (
    dark.overrides ?? {
      background:
        dark.fallback !== undefined ||
        config.assets?.background !== dark.assets?.background ||
        JSON.stringify(config.recipe.background) !== JSON.stringify(dark.recipe.background),
      layers: dark.recipe.layers?.map((layer, i) => differences(config.recipe.layers?.[i], layer)) ?? [],
    }
  );
}

function changeKeys(keys: Set<string>, action: EditAction) {
  switch (action.type) {
    case 'override-property':
      keys.add(action.property);
      break;
    case 'inherit-property':
      keys.delete(action.property);
      if (action.property === 'src' || action.property === 'fill') {
        for (const key of keys) {
          if (key.startsWith(action.property === 'src' ? 'svg.' : 'stop.')) {
            keys.delete(key);
          }
        }
      }
      break;
    case 'replace-image':
      keys.add(action.childIndex === undefined ? 'src' : 'layers');
      for (const key of keys) {
        if (key.startsWith('svg.')) {
          keys.delete(key);
        }
      }
      break;
    case 'toggle-layer-visibility':
      keys.add('visible');
      break;
    case 'update-layout':
      for (const key of Object.keys(action.layout)) {
        keys.add('layout.' + key);
      }
      break;
    case 'update-layer':
      for (const key of Object.keys(action.patch)) {
        if (key !== 'name') {
          keys.add(key);
        }
      }
      if ('fill' in action.patch) {
        for (const key of keys) {
          if (key.startsWith('stop.')) {
            keys.delete(key);
          }
        }
      }
      break;
    case 'set-color':
      if (action.target.slot === 'svg') {
        keys.add('svg.' + action.target.index);
      } else if (action.target.slot === 'stop' && !keys.has('fill')) {
        keys.add('stop.' + action.target.index);
      } else {
        keys.add('fill');
      }
      break;
    case 'set-stroke-width':
      keys.add('svg.' + action.index);
      break;
    case 'update-glass':
      for (const key of differences({}, action.glass, 'liquidGlass.')) {
        keys.add(key);
      }
      break;
    case 'set-glass-effect':
      keys.add('liquidGlass.effects.' + action.key);
      break;
    case 'reset-glass-effects':
      for (const key of keys) {
        if (key.startsWith('liquidGlass.effects.')) {
          keys.delete(key);
        }
      }
      break;
    default:
      break;
  }
}

export function syncDark(
  before: StudioState,
  next: StudioState,
  action: EditAction,
  editingDark: boolean,
): StudioState {
  const dark = next.config.dark;
  if (
    !dark ||
    action.type === 'load-preset' ||
    action.type === 'update-target' ||
    action.type === 'reset-target' ||
    (action.type === 'import' && action.recipe)
  ) {
    return next;
  }
  const overrides = darkOverrides(before.config.dark ? before.config : next.config);
  const oldLayers = before.config.recipe.layers ?? [];
  const layers = next.config.recipe.layers ?? [];
  const structure = oldLayers.length !== layers.length || action.type === 'move-layer';
  const edited =
    action.type === 'set-color'
      ? action.target.layer
      : action.type === 'set-stroke-width'
        ? action.layer
        : 'index' in action
          ? action.index
          : undefined;
  const layerKeys: Array<Array<string>> = [];
  const resolved = layers.map((layer, index) => {
    let source = structure ? oldLayers.indexOf(layer) : index;
    if (action.type === 'duplicate-layer' && index === action.index) {
      source = index;
    }
    const keys = new Set(overrides.layers[source] ?? []);
    if ((editingDark || action.type === 'inherit-property') && edited === index) {
      changeKeys(keys, action);
    }
    if (!editingDark && action.type === 'replace-image' && index === action.index) {
      for (const key of keys) {
        if (key.startsWith('svg.')) {
          keys.delete(key);
        }
      }
    }
    let variant = dark.recipe.layers?.[source] ?? layer;
    // A linked Dark fill follows the same stop after inserting, crossing or reversing stops.
    if (
      !editingDark &&
      action.type === 'update-layer' &&
      action.index === index &&
      'fill' in action.patch &&
      !keys.has('fill')
    ) {
      const old = new Set(keys);
      for (const key of old) {
        if (key.startsWith('stop.')) {
          keys.delete(key);
        }
      }
      const fill = action.patch.fill;
      if (
        fill?.type === 'gradient' &&
        action.stopSources &&
        variant.type !== 'group' &&
        variant.fill?.type === 'gradient'
      ) {
        const previous = variant.fill.stops;
        const sources = action.stopSources;
        const stops = fill.stops.map((stop, i) => {
          const from = sources[i];
          if (typeof from === 'number' && old.has('stop.' + from) && previous[from]) {
            keys.add('stop.' + i);
            return { ...stop, color: previous[from].color };
          }
          return stop;
        });
        variant = { ...variant, fill: { ...fill, stops } };
      }
    }
    layerKeys.push([...keys]);
    return materialize(layer, variant, keys, next);
  });
  const background =
    action.type !== 'inherit-background' &&
    (overrides.background ||
      (editingDark &&
        (action.type === 'set-background' ||
          action.type === 'reset-fallback' ||
          (action.type === 'set-color' && action.target.layer === undefined))));
  const surface = background ? dark : next.config;
  const recipe = {
    ...dark.recipe,
    name: next.config.recipe.name,
    background: surface.recipe.background,
    layers: resolved,
  };
  const assets =
    surface.assets?.background || surface.assets?.fallback
      ? { background: surface.assets.background, fallback: surface.assets.fallback }
      : undefined;
  return {
    ...next,
    config: {
      ...next.config,
      dark: {
        recipe,
        assets,
        fallback: surface.fallback,
        overrides: { background, layers: layerKeys },
      },
    },
  };
}
