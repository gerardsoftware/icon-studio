import { decodeDataUrl, listLayerEntries, MaxLayers, splitAssetSource } from '@icon-studio/core/browser';
import type { IconConfigV1, ImageLayerSpec } from '@icon-studio/core/browser';
import { getSlug } from '#studio/files';
import { darkOverrides } from '#studio/dark';
import { rangeIndices } from '#studio/groups';
import type { LayerRange } from '#studio/groups';
import { inlineFile } from '#studio/state';
import type { StudioState } from '#studio/state';

export interface StudioAsset {
  readonly name: string;
  readonly source: string;
  readonly instances: Array<LayerRange>;
  otherUses: number;
}

function imageSource(layer: ImageLayerSpec) {
  return layer.artwork?.shape ? undefined : (layer.artwork?.source ?? layer.src);
}

/** A folder containing several references to one SVG counts as one instance. */
export function instanceSource(config: IconConfigV1, range: LayerRange) {
  const parts = rangeIndices(range).flatMap((index) => {
    const layer = config.recipe.layers?.[index];
    return layer?.type === 'group' ? [...(layer.layers ?? [])] : layer ? [layer] : [];
  });
  const first = parts[0];
  const source = first && imageSource(first);
  if (!source || parts.some((part) => imageSource(part) !== source || (parts.length > 1 && !part.artwork?.element))) {
    return;
  }
  if (parts.length > 1 && new Set(parts.map((part) => part.artwork?.element)).size !== parts.length) {
    return;
  }
  return source;
}

export function availableKey(keys: ReadonlySet<string>, stem: string) {
  let name = stem;
  for (let i = 2; keys.has(name); i++) {
    name = stem + '-' + i;
  }
  return name;
}

/** Index references without serializing SVGs or decoding raster files on each canvas edit. */
export function studioAssets(config: IconConfigV1) {
  const assets = new Map<string, StudioAsset>();
  const names = new Set<string>();
  function register(source: string, key?: string, label?: string): StudioAsset {
    const previous = assets.get(source);
    if (previous) {
      return previous;
    }
    const path = !source.trimStart().startsWith('<') && !source.startsWith('data:');
    const filename = path
      ? source
          .split('/')
          .at(-1)
          ?.replace(/\.[^.]+$/, '')
      : undefined;
    const name = availableKey(names, getSlug(key || filename || label, 'asset'));
    names.add(name);
    const asset = { source, name, instances: [], otherUses: 0 };
    assets.set(source, asset);
    return asset;
  }
  for (const [key, source] of Object.entries(config.assetSources ?? {})) {
    register(source, key);
  }
  function extra(source?: string, key?: string) {
    if (source) {
      register(source, key).otherUses++;
    }
  }
  const folders = (config.layerGroups ?? []).toSorted((a, b) => b.count - a.count);
  const layers = config.recipe.layers ?? [];
  for (let index = 0; index < layers.length; index++) {
    const item = layers[index];
    if (!item) {
      continue;
    }
    const folder = folders.find((f) => f.start === index && instanceSource(config, f));
    const range = { start: index, count: folder?.count ?? 1 };
    const source = instanceSource(config, range);
    if (source) {
      const first = item.type === 'group' ? item.layers?.[0] : item;
      register(source, first?.artwork?.key, folder?.name ?? item.name).instances.push(range);
      index += range.count - 1;
    } else if (item.type === 'group') {
      for (const part of item.layers ?? []) {
        extra(imageSource(part), part.artwork?.key);
      }
    }
  }
  extra(config.assets?.background);
  extra(config.assets?.fallback);
  const designs = config.variants ? Object.values(config.variants).map((v) => v.design) : [config.dark];
  for (const dark of designs) {
    if (!dark) {
      continue;
    }
    const overrides = darkOverrides({ ...config, dark });
    dark?.recipe.layers?.forEach((layer, index) => {
      const keys = overrides.layers[index] ?? [];
      function night(part: ImageLayerSpec, prefix: string) {
        if (keys.includes(prefix + 'src')) {
          extra(imageSource(part), part.artwork?.key);
        }
      }
      if (layer.type === 'group') {
        layer.layers?.forEach((part, i) => night(part, 'layers.' + i + '.'));
      } else {
        night(layer, '');
      }
    });

    if (overrides.background) {
      extra(dark?.assets?.background);
      extra(dark?.assets?.fallback);
    }
  }
  extra(config.assets?.favicon);
  if (config.androidThemed === 'asset') {
    extra(config.assets?.monochrome);
  }
  for (const target of Object.values(config.targets ?? {})) {
    const background = target?.background;
    if (background && typeof background === 'object' && 'src' in background) {
      extra(background.src);
    }
  }
  return assets;
}

export function rememberAssets(config: IconConfigV1) {
  const entries = [...studioAssets(config).values()];
  if (entries.every(({ source, name }) => config.assetSources?.[name] === source)) {
    return config;
  }
  return { ...config, assetSources: Object.fromEntries(entries.map(({ source, name }) => [name, source])) };
}

export function usageCount(asset: StudioAsset) {
  return asset.instances.length + asset.otherUses;
}

export function withoutAsset(config: IconConfigV1, asset: StudioAsset) {
  const entries = Object.entries(config.assetSources ?? {}).filter(([, source]) => source !== asset.source);
  return { ...config, assetSources: entries.length ? Object.fromEntries(entries) : undefined };
}

export function renameAsset(config: IconConfigV1, asset: StudioAsset, name: string) {
  if (!name.trim()) {
    throw new Error('Enter an asset name.');
  }
  const sources = rememberAssets(config).assetSources ?? {};
  const taken = new Set(Object.keys(sources));
  taken.delete(asset.name);
  const id = availableKey(taken, getSlug(name, 'asset'));
  if (id === asset.name) {
    return config;
  }
  return {
    ...config,
    assetSources: Object.fromEntries(
      Object.entries(sources).map(([key, value]) => [value === asset.source ? id : key, value]),
    ),
  };
}

export function assetArtwork(files: StudioState['files'], source: string) {
  const content = inlineFile(files, source);
  if (content.startsWith('data:image/svg+xml')) {
    return { svg: new TextDecoder().decode(decodeDataUrl(content)) };
  }
  return content.trimStart().startsWith('<') ? { svg: content } : { src: content };
}

export function assetParts(svg?: string) {
  return svg ? splitAssetSource(svg) : undefined;
}

export function canInsert(config: IconConfigV1, asset: StudioAsset, partCount = 1) {
  const range = asset.instances[0];
  const added = range
    ? listLayerEntries({ layers: config.recipe.layers?.slice(range.start, range.start + range.count) }).length
    : partCount;
  return added + listLayerEntries(config.recipe).length <= MaxLayers;
}
