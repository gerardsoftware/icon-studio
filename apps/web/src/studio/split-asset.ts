import { deconstructSvgLayers, importSvgLayers, listLayerEntries, MaxLayers } from '@icon-studio/core/browser';
import type { IconConfigV1, ImageLayerSpec } from '@icon-studio/core/browser';

import { assetArtwork } from '#studio/assets';
import { darkOverrides } from '#studio/dark';
import { groupName, rangeIndices, selectionRange } from '#studio/groups';
import type { LayerGroup } from '#studio/groups';
import { monoOverrides } from '#studio/mono';
import { allocateUniqueName, collectLayerNames, getSnapshot } from '#studio/state';
import type { StudioState } from '#studio/state';

type Split = NonNullable<ReturnType<typeof importSvgLayers>>;
type Part = Split['layers'][number];

function sourceParts(state: StudioState, layer: ImageLayerSpec) {
  if (!layer.src || layer.artwork?.shape) {
    return;
  }
  // Use the rendered source, which includes edits and excludes previously deleted siblings.
  const { svg } = assetArtwork(state.files, layer.src);
  return svg ? deconstructSvgLayers(svg) : undefined;
}

function asLayer(base: ImageLayerSpec, part: Part, identity: { id: string; name: string }): ImageLayerSpec {
  return {
    ...base,
    ...identity,
    src: part.svg,
    artwork: part.shape ? { shape: part.shape } : { source: part.svg },
  };
}

/** Replace a single stack position with a folder. All index-based state follows the inserted children. */
function expand(state: StudioState, index: number, layer: ImageLayerSpec, split: Split) {
  const { config } = state;
  const stack = config.recipe.layers ?? [];
  const count = split.layers.length;
  const delta = count - 1;
  if (listLayerEntries(config.recipe).length + delta > MaxLayers) {
    throw new Error(
      `Deconstructing this SVG adds ${delta} layers. Remove layers to stay within the ${MaxLayers}-layer limit.`,
    );
  }
  const taken = collectLayerNames(stack);
  const identities = split.layers.map((part) => ({
    id: crypto.randomUUID(),
    name: allocateUniqueName(part.name, taken),
  }));
  function children(base: ImageLayerSpec, parts: Split) {
    return identities.map((identity, i) => {
      const part = parts.layers[i];
      if (!part) {
        throw new Error('This variant uses different shapes. Reset its artwork before deconstructing.');
      }
      return asLayer(base, part, identity);
    });
  }
  const layers = stack.toSpliced(index, 1, ...children(layer, split));
  const positions = identities.map((_, i) => index + i);
  const move = (i: number) => (i > index ? i + delta : i);
  const groups: Array<LayerGroup> = (config.layerGroups ?? []).map((group) => ({
    ...group,
    start: move(group.start),
    count: move(group.start + group.count) - move(group.start),
  }));
  const folder = groups.find((item) => item.start === index && item.count === count);
  if (!folder) {
    groups.push({
      id: layer.id ?? crypto.randomUUID(),
      name: groupName(groups, layer.name ?? 'Artwork'),
      start: index,
      count,
      sharedGlass: true,
    });
  }
  for (const group of split.groups) {
    groups.push({ ...group, start: index + group.start, id: crypto.randomUUID(), name: groupName(groups, group.name) });
  }
  if (groups.length > MaxLayers) {
    throw new Error('Ungroup some folders before deconstructing this SVG.');
  }
  groups.sort((a, b) => a.start - b.start || b.count - a.count);

  function expandDesign(dark: IconConfigV1['dark'], bindings: IconConfigV1['colorVariables']) {
    const overrides = darkOverrides({ ...config, dark });
    const night = dark?.recipe.layers?.[index];
    const keys = overrides.layers[index] ?? [];
    const separate = keys.includes('src');
    const nightSplit =
      night && night.type !== 'group' && !separate && night.src !== layer.src ? sourceParts(state, night) : split;
    if (!nightSplit || nightSplit.layers.length !== count) {
      throw new Error('Reset the variant artwork before deconstructing this SVG.');
    }
    function mapStyle(i: number, field: number, design: 'default' | 'dark') {
      if (design === 'dark' && separate) {
        return i === 0 ? field : -1;
      }
      return (design === 'dark' ? nightSplit : split)?.layers[i]?.origins?.indexOf(field) ?? -1;
    }
    function expandDark() {
      if (!dark || !night || night.type === 'group' || !nightSplit) {
        return dark;
      }
      const parts = children(night, nightSplit);
      // An independent Dark image should still render exactly once.
      if (separate) {
        parts.forEach((part, i) => {
          parts[i] = i === 0 ? { ...night, ...identities[i] } : { ...part, visible: false };
        });
      }
      const fields = positions.map((_, i) => {
        if (separate) {
          return i === 0 ? keys : ['visible'];
        }
        return keys.flatMap((key) => {
          if (!key.startsWith('svg.')) {
            return [key];
          }
          const n = mapStyle(i, Number(key.slice(4)), 'dark');
          return n < 0 ? [] : ['svg.' + n];
        });
      });
      return {
        ...dark,
        recipe: { ...dark.recipe, layers: dark.recipe.layers?.toSpliced(index, 1, ...parts) },
        overrides: { ...overrides, layers: overrides.layers.toSpliced(index, 1, ...fields) },
      };
    }
    const nextDark = expandDark();
    const colorVariables = bindings?.map((variable) => ({
      ...variable,
      bindings: variable.bindings.flatMap((binding) => {
        if (binding.layer === undefined) {
          return [binding];
        }
        if (binding.layer !== index) {
          return [{ ...binding, layer: move(binding.layer) }];
        }
        return positions.flatMap((position, i) => {
          if (binding.slot !== 'svg' || binding.index === undefined) {
            return [{ ...binding, layer: position }];
          }
          const field = mapStyle(i, binding.index, binding.design);
          return field < 0 ? [] : [{ ...binding, layer: position, index: field }];
        });
      }),
    }));
    return { design: nextDark, bindings: colorVariables };
  }
  function expandMono(mono: IconConfigV1['monoLayers']) {
    return mono?.length
      ? stack.flatMap((_, i) => (i === index ? positions.map(() => mono[i] ?? {}) : [mono[i] ?? {}]))
      : mono;
  }
  const { design: nextDark, bindings: colorVariables } = expandDesign(config.dark, config.colorVariables);
  const variants =
    config.variants &&
    Object.fromEntries(
      Object.entries(config.variants).map(([id, v]) => [
        id,
        v.type === 'monochrome'
          ? { ...v, monoLayers: expandMono(v.monoLayers) }
          : { ...v, ...expandDesign(v.design, v.bindings) },
      ]),
    );
  const targets =
    config.targets &&
    Object.fromEntries(
      Object.entries(config.targets).map(([target, settings]) => {
        const patches = { ...settings?.layerOverrides };
        const patch = layer.name && patches[layer.name];
        if (!layer.name || !patch) {
          return [target, settings];
        }
        delete patches[layer.name];
        for (const { name } of identities) {
          patches[name] = patch;
        }
        return [target, { ...settings, layerOverrides: patches }];
      }),
    );

  const original = state.initialLayers[index] ?? layer;
  const initial = original.type !== 'group' ? original : layer;
  const resetSvg = initial.src && initial.src !== layer.src ? assetArtwork(state.files, initial.src).svg : undefined;
  const initialSplit = resetSvg ? importSvgLayers(resetSvg) : split;
  const resets = children(initial, initialSplit?.layers.length === count ? initialSplit : split);
  const locked = state.locked && new Set(state.locked);
  if (locked?.delete(original)) {
    for (const reset of resets) {
      locked.add(reset);
    }
  }
  const groupVisibility =
    state.groupVisibility &&
    Object.fromEntries(
      Object.entries(state.groupVisibility).map(([design, saved]) => {
        const updated = new Map(saved);
        const value = updated.get(original);
        if (value) {
          updated.delete(original);
          for (const reset of resets) {
            updated.set(reset, value);
          }
        }
        return [design, updated];
      }),
    );
  const range = state.range
    ? selectionRange(rangeIndices(state.range).flatMap((i) => (i === index ? positions : [move(i)])))
    : state.selected === index
      ? { start: index, count }
      : undefined;
  return {
    ...state,
    config: {
      ...config,
      recipe: { ...config.recipe, layers },
      assets:
        config.assets && layer.name && config.assets.foregroundLayer === layer.name
          ? { ...config.assets, foregroundLayer: undefined }
          : config.assets,
      layerGroups: groups,
      dark: config.dark && nextDark,
      colorVariables,
      targets,
      variants,
      monoLayers: expandMono(
        config.monoLayers ?? (config.androidThemed === 'logo' ? monoOverrides(config) : undefined),
      ),
    },
    initialLayers: state.initialLayers.toSpliced(index, 1, ...resets),
    locked,
    groupVisibility,
    selected: state.selected === null ? null : move(state.selected),
    range,
  } satisfies StudioState;
}

/** Expand from the front so names follow the layer list and single-layer conversions keep their final indices. */
export function splitAssets(state: StudioState, indices: ReadonlySet<number>) {
  let next = state;
  const remaining = new Set<number>();
  let offset = 0;
  for (const original of [...indices].sort((a, b) => a - b)) {
    const index = original + offset;
    const layer = next.config.recipe.layers?.[index];
    const split = layer && layer.type !== 'group' ? sourceParts(next, layer) : undefined;
    if (!layer || layer.type === 'group' || !split) {
      remaining.add(index);
      continue;
    }
    next = expand(next, index, layer, split);
    offset += split.layers.length - 1;
  }
  return { next, remaining, changes: getSnapshot(next) };
}
