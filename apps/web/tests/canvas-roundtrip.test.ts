import {
  createBrowserImageEngine,
  createPreviewRenderer,
  DefaultRenderer,
  deriveRenderVariant,
} from '@icon-studio/core/browser';
import { checkRecipe } from '#studio/validation';
import { expect, it } from 'vite-plus/test';

import { DefaultPreset } from '#presets/presets';
import { buildImportAction } from '#studio/import';
import { moveHandle, readPathModel, writePathData } from '#studio/pencil-points';
import { createStudioState, getLayers, serializeRecipe, studioReducer } from '#studio/state';

async function openRecipe(content: string) {
  const action = await buildImportAction([{ path: 'icon.json', content }]);
  return studioReducer(createStudioState(DefaultPreset), action);
}

const original = JSON.stringify({
  $version: 1,
  name: 'Stroke test',
  background: { fill: 'transparent' },
  layers: [
    {
      name: 'Mark',
      type: 'path',
      viewBox: [0, 0, 24, 24],
      d: 'M8 0H24V24H0V8H8V16H16V8H8Z',
      paint: { fill: '#202020', stroke: '#eeeeee', 'stroke-width': '1' },
      scale: 60,
      effects: { glass: false },
    },
  ],
});

it('keeps a point edit on a stroked path through undo, redo and saving the project', async () => {
  const state = await openRecipe(original);
  const model = readPathModel(getLayers(state)[0], state.files);
  if (!model) {
    throw new Error('The path must be editable');
  }
  const moved = moveHandle(model.network, { kind: 'vertex', vertex: 0 }, { x: 1, y: 2 });
  const d = writePathData(model, moved);
  if (!d) {
    throw new Error('The edited path must be serializable');
  }
  const edited = studioReducer(state, { type: 'edit-path', index: 0, d });
  const saved = serializeRecipe(edited, 'wrapper');
  expect(saved).not.toBe(serializeRecipe(state, 'wrapper'));
  const undone = studioReducer(edited, { type: 'undo' });
  expect(serializeRecipe(undone, 'wrapper')).toBe(serializeRecipe(state, 'wrapper'));
  expect(serializeRecipe(studioReducer(undone, { type: 'redo' }), 'wrapper')).toBe(saved);
  const reopened = await openRecipe(saved);
  const restored = readPathModel(getLayers(reopened)[0], reopened.files);
  expect(restored?.shape).toEqual({ ...model.shape, d });
  expect(restored?.network.vertices[0]).toMatchObject({ x: 9, y: 2 });
});

// A 24-unit path at 60% on a 240-pixel canvas should paint six pixels of stroke on every edge.
it('renders the full centered stroke in the interactive scene, including the two outside edges', async () => {
  const state = await openRecipe(original);
  const checked = await checkRecipe(state);
  if (!checked.ok) {
    throw new Error(checked.message);
  }
  const size = 240;
  const variant = deriveRenderVariant(checked.resolved, { size, enclosure: 'transparent', design: 'default' });
  const render = createPreviewRenderer(createBrowserImageEngine(), DefaultRenderer);
  const rgba = await render(variant.recipe, variant);
  const row = rgba.subarray(size * size * 2);
  const strokes = Array.from({ length: size }, (_, x) =>
    (row[x * 4] ?? 0) > 150 && (row[x * 4 + 3] ?? 0) > 128 ? '|' : ' ',
  )
    .join('')
    .trim()
    .split(/ +/)
    .map((span) => span.length);
  expect(strokes).toEqual([6, 6, 6, 6]);
});
