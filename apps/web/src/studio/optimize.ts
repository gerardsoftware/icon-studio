import { decodeDataUrl, importSvgLayers, listSvgStyles } from '@icon-studio/core/browser';
import type { IconConfigV1, ImageLayerSpec, LayerSpec } from '@icon-studio/core/browser';
import type { StudioState } from '#studio/state';
import { assetArtwork, withoutAsset } from '#studio/assets';
import type { StudioAsset } from '#studio/assets';
import { splitAssets } from '#studio/split-asset';
import { rangeIndices } from '#studio/groups';
import type { LayerRange } from '#studio/groups';

function embedded(src: string) {
  return src.trimStart().startsWith('<') || src.startsWith('data:image/svg+xml');
}

// A vector's src already contains just the selected element, with all edits applied.
// Never split the original asset again: it can include siblings the user deleted.
function convert(layer: ImageLayerSpec, files?: StudioState['files']) {
  const { artwork, src } = layer;
  if (!src || artwork?.shape || (!files && (!embedded(artwork?.source ?? src) || !embedded(src)))) {
    return;
  }
  const source = files && !embedded(src) ? assetArtwork(files, src) : undefined;
  const svg = source ? source.svg : src.startsWith('data:') ? new TextDecoder().decode(decodeDataUrl(src)) : src;
  if (!svg || !svg.trimStart().startsWith('<')) {
    return;
  }
  const part = importSvgLayers(svg, 1)?.layers[0];
  if (part?.shape) {
    // Implicit stroke widths and inherited colors can change position in native markup.
    const before = listSvgStyles(svg);
    const after = listSvgStyles(part.svg);
    const fields = before.map(({ property }) => after.findIndex((field) => field.property === property));
    if (!fields.includes(-1) && new Set(fields).size === fields.length) {
      return { layer: { ...layer, src: part.svg, artwork: { shape: part.shape } }, fields };
    }
  }
  // Preserve gradient stops, masks, and ambiguous style fields verbatim.
  if (artwork?.element) {
    return { layer: { ...layer, artwork: { source: svg } }, fields: [] };
  }
}

type Dark = NonNullable<IconConfigV1['dark']>;

/** Plan a one-for-one conversion. The writer will only embed assets still used by the project. */
export function planOptimization(state: StudioState, indices?: ReadonlySet<number>) {
  const { config } = state;
  const converted = new Map<ImageLayerSpec, ReturnType<typeof convert>>();
  function image(layer: ImageLayerSpec) {
    if (!converted.has(layer)) {
      converted.set(layer, convert(layer, indices ? state.files : undefined));
    }
    return converted.get(layer)?.layer ?? layer;
  }
  function update(layer: LayerSpec, index: number, dark?: Dark): LayerSpec {
    if (indices && !indices.has(index)) {
      return layer;
    }
    const keys = indices && dark?.overrides?.layers[index];
    if (layer.type !== 'group') {
      return keys?.includes('src') ? layer : image(layer);
    }
    const layers = layer.layers?.map((part, i) => (keys?.includes('layers.' + i + '.src') ? part : image(part)));
    return layers?.some((child, i) => child !== layer.layers?.[i]) ? { ...layer, layers } : layer;
  }
  const layers = config.recipe.layers?.map((layer, index) => update(layer, index));
  function fieldIndex(layer: LayerSpec | undefined, child: number | undefined, index: number) {
    const item = layer?.type === 'group' ? layer.layers?.[child ?? -1] : layer;
    return item ? (converted.get(item)?.fields[index] ?? index) : index;
  }
  function variant(dark: Dark | undefined) {
    if (!dark) {
      return;
    }
    const original = dark.recipe.layers;
    const recipe = { ...dark.recipe, layers: original?.map((layer, index) => update(layer, index, dark)) };
    const overrides = dark.overrides;
    const keys = overrides?.layers.map((fields, index) =>
      fields.map((key) =>
        key.replace(/^(?:layers\.(\d+)\.)?svg\.(\d+)$/, (match: string, child: string | undefined, field: string) => {
          const mapped = fieldIndex(original?.[index], child === undefined ? undefined : Number(child), Number(field));
          return match.slice(0, -field.length) + mapped;
        }),
      ),
    );
    return { ...dark, recipe, overrides: overrides && keys && { ...overrides, layers: keys } };
  }
  const dark = variant(config.dark);
  function remap(variables: IconConfigV1['colorVariables'], design: Dark | undefined) {
    return variables?.map((variable) => ({
      ...variable,
      bindings: variable.bindings.map((binding) => {
        if (binding.slot !== 'svg' || binding.layer === undefined || binding.index === undefined) {
          return binding;
        }
        const recipe = binding.design === 'dark' ? design?.recipe : config.recipe;
        return { ...binding, index: fieldIndex(recipe?.layers?.[binding.layer], binding.child, binding.index) };
      }),
    }));
  }
  const colorVariables = remap(config.colorVariables, config.dark);
  const variants =
    config.variants &&
    Object.fromEntries(
      Object.entries(config.variants).map(([id, v]) => [
        id,
        { ...v, design: variant(v.design), bindings: remap(v.bindings, v.design) },
      ]),
    );
  if (![...converted.values()].some(Boolean)) {
    return;
  }
  // Reset values double as identity keys for locked and temporarily hidden layers.
  const initialLayers = state.initialLayers.map((layer, index) => update(layer, index));
  return {
    before: state,
    changes: {
      config: { ...config, recipe: { ...config.recipe, layers }, dark, colorVariables, variants },
      ...resetLayers(state, initialLayers),
    },
  };
}

export function resetLayers(state: StudioState, initialLayers: ReadonlyArray<LayerSpec>) {
  const replacements = new Map(state.initialLayers.map((layer, index) => [layer, initialLayers[index] ?? layer]));
  const replace = (layer: LayerSpec) => replacements.get(layer) ?? layer;
  const groupVisibility =
    state.groupVisibility &&
    Object.fromEntries(
      Object.entries(state.groupVisibility).map(([design, saved]) => [
        design,
        new Map([...(saved ?? [])].map(([layer, value]) => [replace(layer), value])),
      ]),
    );
  return { initialLayers, locked: state.locked && new Set([...state.locked].map(replace)), groupVisibility };
}

/** Convert only the requested instances, or reject the whole edit if conversion would lose artwork. */
export function deconstruct(state: StudioState, asset: StudioAsset, range?: LayerRange) {
  if (!range && asset.otherUses) {
    throw new Error('This asset is also used outside the selected layers. Detach it from those settings first.');
  }
  const indices = new Set((range ? [range] : asset.instances).flatMap(rangeIndices));
  const { next, remaining, changes } = splitAssets(state, indices);
  const plan = remaining.size ? planOptimization(next, remaining) : undefined;
  for (const index of remaining) {
    const layer = plan?.changes.config.recipe.layers?.[index];
    const parts = layer?.type === 'group' ? layer.layers : layer ? [layer] : undefined;
    if (
      !parts?.length ||
      parts.some((part) => !part.artwork?.shape && (!part.artwork?.source || part.artwork.source === asset.source))
    ) {
      throw new Error(
        'This layer needs SVG features that a single editable shape cannot preserve. Keep it as an image.',
      );
    }
  }
  if (!plan && state === next) {
    throw new Error('No editable SVG layers to deconstruct.');
  }
  const config = plan?.changes.config ?? next.config;
  return { ...changes, ...plan?.changes, config: range ? config : withoutAsset(config, asset) };
}
