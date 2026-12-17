import { decodeDataUrl, extractSvgElement, groupSvgSources, shapeSvg } from '@icon-studio/core/browser';
import type { ImageLayerSpec, LayerSpec } from '@icon-studio/core/browser';

import { rememberAssets } from '#studio/assets';
import { getSlug } from '#studio/files';
import { resolveSource } from '#studio/layer-art';
import type { StudioAction, StudioState } from '#studio/state';

export interface AssetSelection {
  readonly name: string;
  readonly start: number;
  readonly count: number;
  readonly child?: number;
  readonly group: boolean;
}

function images(state: StudioState, selection: AssetSelection) {
  const { start, count, child } = selection;
  const layers = state.config.recipe.layers?.slice(start, start + count) ?? [];
  return layers.flatMap((layer) => {
    if (layer.type !== 'group') {
      return [layer];
    }
    const children = layer.layers ?? [];
    return child === undefined ? [...children] : children.slice(child, child + 1);
  });
}

function sourceOf(state: StudioState, layer: ImageLayerSpec) {
  const src = layer.artwork?.source ?? layer.src;
  return src ? resolveSource(state.files, src) : undefined;
}

export function assetStatus(state: StudioState, selection: AssetSelection) {
  const parts = images(state, selection);
  if (!parts.length) {
    return 'No artwork';
  }
  const source = parts[0]?.artwork?.source;
  if (selection.group) {
    if (source && parts.every(({ artwork }) => artwork?.source === source && artwork.element)) {
      return 'Asset';
    }
    if (parts.some((part) => !part.artwork?.shape && sourceOf(state, part)?.mimeType !== 'image/svg+xml')) {
      return 'SVG only';
    }
  } else if (!parts[0]?.artwork?.shape) {
    return parts[0]?.artwork?.element ? 'Shared SVG' : parts[0]?.src ? 'Asset' : 'No artwork';
  }
}

function vectorSource(state: StudioState, layer: ImageLayerSpec) {
  if (layer.artwork?.shape) {
    return shapeSvg(layer.artwork.shape);
  }
  const source = sourceOf(state, layer);
  if (!source || typeof source.key !== 'string') {
    throw new Error('Select SVG artwork to create an asset.');
  }
  const svg = source.origin === 'data-url' ? new TextDecoder().decode(decodeDataUrl(source.key)) : source.key;
  return layer.artwork?.element ? extractSvgElement(svg, layer.artwork.element) : svg;
}

/** Only change the source references. Keep rendered src, styles, transforms and variant edits intact. */
export function declareAsset(state: StudioState, selection: AssetSelection) {
  if (assetStatus(state, selection)) {
    return;
  }
  const parts = images(state, selection);
  const sources = parts.map((part) => vectorSource(state, part));
  const source = selection.group ? groupSvgSources(sources) : sources[0];
  const key = getSlug(selection.name, 'asset');
  const edits = new Map(
    parts.map((part, i) => [part, { key, source, element: selection.group ? 'part-' + (i + 1) : undefined }]),
  );
  function image(layer: ImageLayerSpec) {
    const artwork = edits.get(layer);
    return artwork ? { ...layer, artwork } : layer;
  }
  function update(layer: LayerSpec): LayerSpec {
    if (layer.type !== 'group') {
      return image(layer);
    }
    return layer.layers?.some((child) => edits.has(child)) ? { ...layer, layers: layer.layers.map(image) } : layer;
  }
  const recipe = { ...state.config.recipe, layers: state.config.recipe.layers?.map(update) };
  return rememberAssets({ ...state.config, recipe });
}

export function createLayerAsset(
  state: StudioState,
  selection: AssetSelection,
  dispatch: (action: StudioAction) => void,
  onError: (message: string) => void,
) {
  try {
    const config = declareAsset(state, selection);
    if (config) {
      dispatch({ type: 'declare-asset', config });
    }
  } catch (error) {
    onError(error instanceof Error ? error.message : 'Could not create an asset.');
  }
}
