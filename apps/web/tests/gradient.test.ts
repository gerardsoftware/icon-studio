import { exportAppleIconBundle, resolveRecipeFromMemory } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';

import { DefaultPreset, ShapeSvgs } from '#presets/presets';
import { editGradient } from '#studio/gradient';
import type { Gradient } from '#studio/gradient';
import { buildImportAction } from '#studio/import';
import { createStudioState, serializeRecipe, studioReducer } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

const ramp: Gradient = {
  type: 'gradient',
  angle: 180,
  stops: [
    { color: '#000000', offset: 0 },
    { color: '#FFFFFF', offset: 1 },
  ],
};
const blank = createStudioState(DefaultPreset);
const shape = { type: 'add-layer', name: 'Circle', file: { path: 'circle.svg', content: ShapeSvgs.circle } } as const;
function edit(state: StudioState, ...actions: Array<StudioAction>) {
  return actions.reduce(studioReducer, state);
}
async function reopen(state: StudioState) {
  return edit(blank, await buildImportAction([{ path: 'icon.json', content: serializeRecipe(state, 'wrapper') }]));
}

describe('Gradient controls', () => {
  it('keeps a fade saturated when adding a stop between a color and transparent', () => {
    const fill = {
      ...ramp,
      stops: [
        { offset: 0, color: '#05A48D' },
        { offset: 1, color: '#00000000' },
      ],
    };
    const change = editGradient(fill, 0, { type: 'add', offset: 0.5 });
    expect(change.fill.stops[change.selected]).toEqual({ offset: 0.5, color: '#05A48D80' });
  });

  it('samples the ramp and keeps the same selected color when crossing another stop', () => {
    const added = editGradient(ramp, 0, { type: 'add', offset: 0.25 });
    expect(added.fill.stops[added.selected]).toEqual({ offset: 0.25, color: '#404040' });
    const crossed = editGradient(added.fill, 0, { type: 'move', offset: 0.85 });
    expect(crossed.selected).toBe(1);
    expect(crossed.fill.stops[1]).toEqual({ color: '#000000', offset: 0.85 });
    const removed = editGradient(crossed.fill, 1, { type: 'remove' });
    expect(removed.fill.stops.map((stop) => stop.color)).toEqual(['#404040', '#FFFFFF']);
    expect(editGradient(removed.fill, 0, { type: 'remove' }).fill).toEqual(removed.fill);
  });
  it('adds stops in the largest gap and caps the count at eight', () => {
    let fill = editGradient(ramp, 0, { type: 'add', offset: 0.2 }).fill;
    fill = editGradient(fill, 0, { type: 'add' }).fill;
    expect(fill.stops[2]?.offset).toBe(0.6);
    for (let i = 0; i < 6; i++) {
      fill = editGradient(fill, 0, { type: 'add' }).fill;
    }
    expect(fill.stops).toHaveLength(8);
  });
  it('mirrors the order of coincident stops at a hard transition', () => {
    const fill: Gradient = { ...ramp, stops: ramp.stops.map((stop) => ({ ...stop, offset: 0.3 })) };
    const reverse = editGradient(fill, 0, { type: 'reverse' });
    expect(reverse.fill.stops).toEqual([
      { offset: 0.7, color: '#FFFFFF' },
      { offset: 0.7, color: '#000000' },
    ]);
    expect(editGradient(reverse.fill, reverse.selected, { type: 'reverse' }).fill).toEqual(fill);
  });
  it('undoes a whole drag at once', () => {
    const initial = edit(blank, { type: 'set-background', background: ramp }, { type: 'commit-history' });
    const first = editGradient(ramp, 0, { type: 'move', offset: 0.15 });
    const last = editGradient(first.fill, 0, { type: 'move', offset: 0.45 });
    const after = edit(
      initial,
      { type: 'set-background', background: first.fill, stopSources: first.sources },
      { type: 'set-background', background: last.fill, stopSources: last.sources },
      { type: 'commit-history' },
    );
    expect(after.config.recipe.background).toEqual(last.fill);
    expect(edit(after, { type: 'undo' }).config).toEqual(initial.config);
  });
  it('keeps a background variable linked when a shorthand gradient is reversed and reopened', async () => {
    const reverse = editGradient(ramp, 0, { type: 'reverse' });
    const state = edit(
      blank,
      { type: 'set-background', background: { colors: ['#000000', '#FFFFFF'] } },
      { type: 'add-variable', name: 'Ink', color: '#000000' },
      { type: 'set-color', target: { design: 'default', slot: 'top' }, variable: 0, color: '#000000' },
      { type: 'set-background', background: reverse.fill, stopSources: reverse.sources },
    );
    const edited = edit(await reopen(state), { type: 'update-variable', index: 0, color: '#0066CC' });
    expect(edited.config.recipe.background).toMatchObject({ stops: [{ color: '#FFFFFF' }, { color: '#0066CC' }] });
  });
  it('moves a Dark color override with its stop while inheriting the new position', async () => {
    const reverse = editGradient(ramp, 0, { type: 'reverse' });
    const state = edit(
      blank,
      shape,
      { type: 'update-layer', index: 0, patch: { fill: ramp } },
      { type: 'add-variant', preset: 'dark' },
      { type: 'set-color', target: { design: 'dark', layer: 0, slot: 'stop', index: 0 }, color: '#FF8800' },
      { type: 'select-variant', id: 'default' },
      { type: 'update-layer', index: 0, patch: { fill: reverse.fill }, stopSources: reverse.sources },
    );
    const opened = await reopen(state);
    expect(opened.config.recipe.layers?.[0]).toMatchObject({ fill: reverse.fill });
    expect(opened.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      fill: {
        stops: [
          { offset: 0, color: '#FFFFFF' },
          { offset: 1, color: '#FF8800' },
        ],
      },
    });
  });
  it('reopens angled Apple gradients with the original stop positions', async () => {
    const fill: Gradient = {
      type: 'gradient',
      angle: 45,
      stops: [
        { color: '#000000', offset: 0.25 },
        { color: '#FFFFFF', offset: 0.8 },
      ],
    };
    const state = edit(
      blank,
      shape,
      { type: 'set-background', background: fill },
      { type: 'update-layer', index: 0, patch: { fill } },
    );
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(state, 'wrapper'), new Map()));
    const bundle = exportAppleIconBundle(resolved);
    const content = zipSync(
      Object.fromEntries(Object.entries(bundle.files).map(([key, data]) => [bundle.name + '/' + key, data])),
    );
    const opened = edit(blank, await buildImportAction([{ path: 'AppIcon.icon.zip', content }], true));
    expect(opened.config.recipe.background).toEqual(fill);
    expect(opened.config.recipe.layers?.[0]).toMatchObject({ fill });
  });
});
