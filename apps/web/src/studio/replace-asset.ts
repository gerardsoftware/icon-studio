import { extractSvgElement } from '@icon-studio/core/browser';
import type { ImageLayerSpec, LayerSpec, NativeRecipe } from '@icon-studio/core/browser';

import { assetArtwork, rememberAssets, studioAssets } from '#studio/assets';
import type { StudioAsset } from '#studio/assets';
import { buildImportAction } from '#studio/import';
import { resetLayers } from '#studio/optimize';
import { exportRecipeDocument, inlineFile } from '#studio/state';
import type { ImportedFile, StudioState } from '#studio/state';

/** Resolve every element and style override against the new source before committing a single undo step. */
export async function replaceAsset(state: StudioState, asset: StudioAsset, file: ImportedFile) {
  const files = new Map([[file.path, file.content]]);
  const source = inlineFile(files, file.path);
  if (
    [...studioAssets(state.config).values()].some(
      (other) => other.source !== asset.source && inlineFile(state.files, other.source) === source,
    )
  ) {
    throw new Error('This artwork already belongs to another asset.');
  }
  const recipe = exportRecipeDocument(state, 'wrapper');
  const assets = { ...recipe.assets, [asset.name]: assetArtwork(files, file.path) };
  const action = await buildImportAction([{ path: 'icon.json', content: JSON.stringify({ ...recipe, assets }) }]);
  if (action.type !== 'import' || !action.recipe) {
    throw new Error('Could not load the replacement artwork.');
  }
  const resolved = action.recipe.config;
  const config = rememberAssets(state.config);
  const original = asset.source;
  const change = (value?: string) => (value === original ? source : value);
  function image(layer: ImageLayerSpec, replacement?: ImageLayerSpec) {
    // A newly declared asset can still have shape metadata in the inherited Dark design.
    // Use the resolved document to distinguish inheritance from a separate Dark source.
    if (replacement?.artwork?.key === asset.name) {
      return { ...layer, src: replacement.src, artwork: replacement.artwork };
    }
    if (replacement || layer.artwork?.shape || (layer.artwork?.source ?? layer.src) !== original) {
      return layer;
    }
    const element = layer.artwork?.element;
    const src = element ? extractSvgElement(source, element) : source;
    return { ...layer, src, artwork: { ...layer.artwork, key: asset.name, source } };
  }
  function update(layer: LayerSpec, replacement?: LayerSpec): LayerSpec {
    if (layer.type !== 'group') {
      return image(layer, replacement?.type === 'group' ? undefined : replacement);
    }
    const layers = layer.layers?.map((part, i) =>
      image(part, replacement?.type === 'group' ? replacement.layers?.[i] : undefined),
    );
    return layers?.some((part, i) => part !== layer.layers?.[i]) ? { ...layer, layers } : layer;
  }
  function replaceLayers(current: NativeRecipe, next?: NativeRecipe) {
    return { ...current, layers: current.layers?.map((layer, i) => update(layer, next?.layers?.[i])) };
  }
  function variant(dark: StudioState['config']['dark'], next: StudioState['config']['dark']) {
    return (
      dark && {
        ...dark,
        recipe: replaceLayers(dark.recipe, next?.recipe),
        assets: dark.assets && {
          ...dark.assets,
          background: change(dark.assets.background),
          fallback: change(dark.assets.fallback),
        },
      }
    );
  }
  const targets =
    config.targets &&
    Object.fromEntries(
      Object.entries(config.targets).map(([name, target]) => {
        const bg = target?.background;
        return [
          name,
          bg && typeof bg === 'object' && 'src' in bg && bg.src === original
            ? { ...target, background: { src: source } }
            : target,
        ];
      }),
    );
  return {
    config: {
      ...config,
      targets,
      assetSources: { ...config.assetSources, [asset.name]: source },
      assets: config.assets && {
        ...config.assets,
        background: change(config.assets.background),
        fallback: change(config.assets.fallback),
        favicon: change(config.assets.favicon),
        monochrome: change(config.assets.monochrome),
      },
      recipe: replaceLayers(config.recipe, resolved.recipe),
      dark: variant(config.dark, resolved.variants?.[state.variantId ?? '']?.design),
      variants:
        config.variants &&
        Object.fromEntries(
          Object.entries(config.variants).map(([id, v]) => [
            id,
            { ...v, design: variant(v.design, resolved.variants?.[id]?.design) },
          ]),
        ),
    },
    ...resetLayers(
      state,
      state.initialLayers.map((layer) => update(layer)),
    ),
  };
}
