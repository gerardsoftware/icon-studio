import { shapeSvg } from '@icon-studio/core/browser';
import { expect, it } from 'vite-plus/test';
import { DefaultPreset } from '#presets/presets';
import { PencilDocument } from '#studio/pencil-document';
import { beginPointEdit, moveHandle, readPathModel, readSceneNetwork } from '#studio/pencil-points';
import { createStudioState, getLayers, serializeRecipe, studioReducer } from '#studio/state';

function open() {
  const shape = { type: 'path', viewBox: [0, 0, 100, 100], d: 'M0 0L100 0L100 100L0 100Z' } as const;
  const state = studioReducer(createStudioState(DefaultPreset), {
    type: 'add-layer',
    name: 'Mark',
    shape,
    file: { path: 'mark.svg', content: shapeSvg(shape) },
  });
  return new PencilDocument(state);
}

it('projects a live path from its graph, cancels it, and commits only one step with stable IDs', () => {
  const { scene, read, dispatch } = open();
  const state = read();
  const before = serializeRecipe(state, 'wrapper');
  const ids = [...scene.graph.getAllNodes()].map((node) => node.id);
  const model = readPathModel(getLayers(state)[0], state.files);
  if (!model) {
    throw new Error('Missing path');
  }
  const drag = beginPointEdit(scene, 0, model, state.files);
  if (!drag) {
    throw new Error('Missing drag');
  }
  const original = readSceneNetwork(scene, 0);
  const moved = drag.update(moveHandle(model.network, { kind: 'vertex', vertex: 0 }, { x: 10, y: 15 }));
  if (!moved) {
    throw new Error('Missing point preview');
  }
  expect(moved.world).not.toEqual(original);
  expect(scene.project(state.config.recipe).layers?.[0]).toMatchObject({ artwork: { shape: { d: moved.d } } });
  expect(read()).toBe(state);
  drag.cancel();
  expect(readSceneNetwork(scene, 0)).toEqual(original);
  dispatch({ type: 'edit-path', index: 0, d: moved.d });
  expect(read().past.length).toBe(state.past.length + 1);
  expect(serializeRecipe(read(), 'wrapper')).not.toBe(before);
  const vertex = moved.world.vertices[0];
  expect(readSceneNetwork(scene, 0)?.vertices[0]?.x).toBeCloseTo(vertex?.x ?? Number.NaN);
  dispatch({ type: 'undo' });
  expect(serializeRecipe(read(), 'wrapper')).toBe(before);
  dispatch({ type: 'redo' });
  expect([...scene.graph.getAllNodes()].map((node) => node.id)).toEqual(ids);
  expect(readSceneNetwork(scene, 0)?.vertices[0]?.y).toBeCloseTo(vertex?.y ?? Number.NaN);
});

it('keeps the same layer through style, order, delete, history and variant changes', () => {
  const { scene, read, dispatch } = open();
  const id = scene.layerIds.get(0);
  if (!id) {
    throw new Error('Missing layer');
  }
  dispatch({ type: 'update-layer', index: 0, patch: { opacity: 36, blendMode: 'multiply' } });
  expect(scene.graph.getNode(id)).toMatchObject({ opacity: 0.36, blendMode: 'MULTIPLY' });
  dispatch({ type: 'duplicate-layer', index: 0 });
  expect(scene.layerIds.get(1)).toBe(id);
  dispatch({ type: 'move-layer', index: 1, offset: -1 });
  expect(scene.layerIds.get(0)).toBe(id);
  expect(scene.graph.getNode(scene.pageId)?.childIds.at(-1)).toBe(id);
  dispatch({ type: 'delete-layer', index: 0 });
  expect(scene.graph.getNode(id)).toBeFalsy();
  dispatch({ type: 'undo' });
  expect(scene.layerIds.get(0)).toBe(id);
  dispatch({ type: 'add-variant', preset: 'dark' });
  const variant = read().variantId;
  if (!variant || variant === 'default') {
    throw new Error('Missing variant');
  }
  dispatch({ type: 'update-layout', index: 0, layout: { x: 42 } });
  expect(scene.readLayout(0)?.x).toBe(42);
  dispatch({ type: 'select-variant', id: 'default' });
  expect(scene.readLayout(0)?.x).toBe(0);
  dispatch({ type: 'select-variant', id: variant });
  expect(scene.readLayout(0)?.x).toBe(42);
  expect(scene.layerIds.get(0)).toBe(id);
});

it('stages a gesture entirely in the graph and persists the accepted sparse layout', () => {
  const { scene, read, dispatch } = open();
  const before = read();
  const layout = scene.readLayout(0);
  if (!layout) {
    throw new Error('Missing layout');
  }
  scene.applyLayouts(new Map([[0, { ...layout, x: 26 }]]));
  expect(scene.project(before.config.recipe).layers?.[0]).toMatchObject({ layout: { x: 26 } });
  expect(read()).toBe(before);
  scene.cancelLayouts();
  expect(scene.readLayout(0)).toEqual(layout);
  dispatch({ type: 'update-layout', index: 0, layout: { x: 900 } });
  expect(scene.readLayout(0)?.x).toBe(512);
  expect(getLayers(read())[0]).toMatchObject({ layout: { x: 512 } });
  dispatch({ type: 'undo' });
  expect(scene.readLayout(0)).toEqual(layout);
});

it('keeps the graph attached when undo restores metadata without changing artwork', () => {
  const { scene, read, dispatch } = open();
  dispatch({ type: 'set-guides', guides: [{ axis: 'x', position: 0.25 }] });
  dispatch({ type: 'undo' });
  expect(read().scene).toBe(scene);
  dispatch({ type: 'redo' });
  expect(read().scene).toBe(scene);
});
