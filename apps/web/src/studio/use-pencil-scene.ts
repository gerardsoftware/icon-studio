import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { Preset } from '#presets/presets';
import type { LayerTransform } from '#studio/canvas-geometry';
import type { ImageCache } from '#studio/layer-art';
import { PencilDocument } from '#studio/pencil-document';
import type { PencilScene } from '#studio/pencil-scene';
import { createStudioState } from '#studio/state';
import type { StudioState } from '#studio/state';

/** Dispatch outside React state updaters, which React may replay. */
export function useStudioDocument(preset: Preset) {
  const [document, setDocument] = useState(() => new PencilDocument(createStudioState(preset)));
  const state = useSyncExternalStore(document.subscribe, document.read, document.read);
  const setState = useCallback((next: StudioState) => setDocument(new PencilDocument(next)), []);
  return { state, setState, dispatch: document.dispatch };
}

export function usePencilScene(state: StudioState, images: ImageCache, imageVersion: number, standalone: boolean) {
  const scene = standalone ? undefined : state.scene;
  useSyncExternalStore<PencilScene['items'] | undefined>(
    scene?.subscribeMeasurements ?? subscribeEmpty,
    scene?.readItems ?? readEmpty,
    readEmpty,
  );
  useLayoutEffect(() => {
    if (scene) {
      scene.measure(images);
    }
  }, [scene, images, imageVersion, state.config]);
  useLayoutEffect(() => () => scene?.cancelLayouts(), [scene]);
  return { scene, items: scene?.items ?? [], transforms: scene?.transforms ?? new Map<string, LayerTransform>() };
}

export function editLayouts(scene: PencilScene, layouts: ReadonlyMap<number, LayerTransform>) {
  scene.applyLayouts(layouts);
  const result = new Map<number, LayerTransform>();
  for (const index of layouts.keys()) {
    const layout = scene.readLayout(index);
    if (layout) {
      result.set(index, layout);
    }
  }
  return result;
}

function subscribeEmpty() {
  return () => {};
}

function readEmpty() {
  return undefined;
}
