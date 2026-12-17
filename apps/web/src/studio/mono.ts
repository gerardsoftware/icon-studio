import { applyMonoLayers, listLayerEntries } from '@icon-studio/core/browser';
import type { IconConfigV1 } from '@icon-studio/core/browser';
import type { EditAction, StudioState } from '#studio/state';

type MonoLayers = NonNullable<IconConfigV1['monoLayers']>;
type MonoLayer = MonoLayers[number];

export function hasMonoSource(config: IconConfigV1) {
  return listLayerEntries(config.recipe).some(
    ({ layer }) => layer.type !== 'group' && (layer.src || (layer.fill && layer.fill.type !== 'none')),
  );
}

export function monoOverrides(config: IconConfigV1): MonoLayers {
  return config.monoLayers ?? [];
}

export function monoRecipe(config: IconConfigV1) {
  return { ...config.recipe, layers: applyMonoLayers(config.recipe.layers ?? [], monoOverrides(config)) };
}

export function monoKeys(config: IconConfigV1, index: number) {
  const patch = monoOverrides(config)[index];
  return [
    ...(patch?.visible === undefined ? [] : ['visible']),
    ...Object.keys(patch?.layout ?? {}).map((field) => 'layout.' + field),
  ];
}

/** A handled action returns a snapshot. Other actions (including shared stack edits) use the normal reducer. */
export function editMono(state: StudioState, action: EditAction): StudioState | undefined {
  switch (action.type) {
    case 'reset-fallback':
    case 'set-background':
    case 'inherit-background':
    case 'rename-layer':
    case 'replace-image':
    case 'set-color':
    case 'set-stroke-width':
    case 'update-layer':
    case 'update-glass':
    case 'set-glass-effect':
    case 'reset-glass-effects':
    case 'reset-property':
      return state;
    case 'toggle-layer-visibility':
    case 'update-layout':
    case 'override-property':
    case 'inherit-property':
      break;
    default:
      return;
  }
  const { config } = state;
  const { index } = action;
  const layers = config.recipe.layers ?? [];
  const base = layers[index];
  if (!base || config.androidThemed === 'asset') {
    return state;
  }
  const overrides = monoOverrides(config);
  const current = overrides[index] ?? {};
  let patch: MonoLayer;
  if (action.type === 'toggle-layer-visibility') {
    patch = { ...current, visible: (current.visible ?? base.visible) === false };
  } else if (action.type === 'update-layout') {
    patch = { ...current, layout: { ...current.layout, ...action.layout } };
  } else if (action.property === 'visible') {
    patch = { ...current, visible: action.type === 'inherit-property' ? undefined : base.visible !== false };
  } else {
    const key = action.property.slice('layout.'.length);
    if (
      base.type === 'group' ||
      !action.property.startsWith('layout.') ||
      (key !== 'x' && key !== 'y' && key !== 'scale' && key !== 'rotation')
    ) {
      return state;
    }
    const layout = { ...current.layout };
    if (action.type === 'inherit-property') {
      delete layout[key];
    } else {
      layout[key] = base.layout?.[key] ?? (key === 'scale' ? (action.scale ?? 100) : 0);
    }
    patch = { ...current, layout: Object.keys(layout).length ? layout : undefined };
  }
  const monoLayers = layers.map((_, i) => (i === index ? patch : (overrides[i] ?? {})));
  return { ...state, config: { ...config, monoLayers } };
}

/** Move variant overrides along with shared layers, including when Mono is temporarily off. */
export function syncMono(before: StudioState, next: StudioState, action: EditAction): StudioState {
  if (action.type === 'load-preset' || (action.type === 'import' && action.recipe)) {
    return next;
  }
  const layers = next.config.recipe.layers ?? [];
  const old = before.config.recipe.layers ?? [];
  if (layers.length === old.length && action.type !== 'move-layer') {
    return next;
  }
  if (!next.config.monoLayers && next.config.androidThemed !== 'logo') {
    return next;
  }
  const current = monoOverrides(before.config);
  const monoLayers = layers.map((layer, i) => {
    const source = action.type === 'duplicate-layer' && i === action.index ? action.index : old.indexOf(layer);
    return current[source] ?? {};
  });
  return { ...next, config: { ...next.config, monoLayers } };
}
