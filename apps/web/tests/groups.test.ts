import { deriveRenderVariant, exportAppleIconBundle } from '@icon-studio/core/browser';
import { describe, expect, it } from 'vite-plus/test';
import { DefaultPreset } from '#presets/presets';
import { selectionRange, toggleSelection } from '#studio/groups';
import { buildImportAction } from '#studio/import';
import { createStudioState, getLayers, serializeRecipe, studioReducer } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';
import { checkRecipe } from '#studio/validation';

const stack = {
  path: 'stack.svg',
  content:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="#000000"><path id="Top" d="M2 6L12 2L22 6L12 10Z"/><path id="Middle" d="M2 11L12 15L22 11V13L12 17L2 13Z"/><path id="Bottom" d="M2 16L12 20L22 16V18L12 22L2 18Z"/></svg>',
};
const range = { start: 0, count: 3 };
const initial = createStudioState(DefaultPreset);
function edit(state: StudioState, ...actions: Array<StudioAction>) {
  return actions.reduce(studioReducer, state);
}
const loaded = edit(initial, { type: 'import', recipe: null, files: [stack] });

describe('Studio SVG groups', () => {
  it('edits only the selected path and round trips the project without requiring the original file', async () => {
    expect(getLayers(loaded).map((layer) => layer.name)).toEqual(['Bottom', 'Middle', 'Top']);
    expect(loaded.range).toMatchObject(range);
    const middle = getLayers(loaded)[1];
    if (!middle || middle.type === 'group' || !middle.src) {
      throw new Error('Expected an editable path');
    }
    const edited = edit(
      loaded,
      { type: 'rename-group', start: 0, name: 'Brand' },
      {
        type: 'set-color',
        target: { design: 'default', slot: 'svg', layer: 1, index: 0 },
        color: '#123456',
        svg: middle.src,
      },
    );
    expect(edited.files.has(stack.path)).toBe(false);
    expect(getLayers(edited).map((layer) => layer.type !== 'group' && layer.src?.includes('#123456'))).toEqual([
      false,
      true,
      false,
    ]);
    const saved = serializeRecipe(edited, 'wrapper');
    const opened = edit(initial, await buildImportAction([{ path: 'icon.json', content: saved }]));
    expect(opened.config.layerGroups).toEqual(edited.config.layerGroups);
    expect(opened.range).toMatchObject(range);
    expect(serializeRecipe(opened, 'wrapper')).toEqual(saved);
    expect(getLayers(opened).map((layer) => layer.type !== 'group' && layer.src)).toEqual(
      getLayers(edited).map((layer) => layer.type !== 'group' && layer.src),
    );
    expect(JSON.parse(saved)).toMatchObject({
      layers: [
        {
          name: 'Brand',
          type: 'group',
          layers: [
            { type: 'path', name: 'Bottom', viewBox: [0, 0, 24, 24], d: 'M2 16L12 20L22 16V18L12 22L2 18Z' },
            { type: 'path', name: 'Middle', styles: { 0: '#123456' } },
            { type: 'path', name: 'Top' },
          ],
        },
      ],
    });
    expect(await checkRecipe(opened)).toMatchObject({ ok: true, report: { warnings: [] } });
  });

  it('drops deleted geometry on save and can undo deletion after ungrouping', async () => {
    const removed = edit(loaded, { type: 'delete-layer', index: 1 });
    const ungrouped = edit(removed, { type: 'edit-range', range: { start: 0, count: 2 }, command: 'ungroup' });
    for (const current of [removed, ungrouped]) {
      const saved = serializeRecipe(current, 'wrapper');
      expect(saved).not.toContain('M2 11L12 15');
      expect(JSON.parse(saved)).not.toHaveProperty('assets');
      const reopened = edit(initial, await buildImportAction([{ path: 'icon.json', content: saved }]));
      expect(getLayers(reopened).map((layer) => layer.name)).toEqual(['Bottom', 'Top']);
      expect(serializeRecipe(reopened, 'wrapper')).toBe(saved);
    }
    const layers = JSON.parse(serializeRecipe(ungrouped, 'wrapper')).layers;
    expect(layers).toMatchObject([
      { type: 'path', name: 'Bottom' },
      { type: 'path', name: 'Top' },
    ]);
    expect(edit(ungrouped, { type: 'undo' }, { type: 'undo' }).config).toEqual(loaded.config);
    expect(serializeRecipe(edit(ungrouped, { type: 'undo' }, { type: 'undo' }), 'wrapper')).toContain('M2 11L12 15');
  });

  it('keeps only the resources of a complex sibling and drops the last unused asset', async () => {
    const content = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
      <defs><linearGradient id="sun"><stop stop-color="gold"/></linearGradient><linearGradient id="unused"/></defs>
      <rect width="48" height="48" fill="url(#sun)"/>
      <g id="Badge" transform="translate(4 8)" fill="#BB2244">
        <circle cx="14" cy="20" r="6"/><rect x="2" y="1" width="6" height="8" rx="2"/>
      </g>
    </svg>`;
    const mixed = edit(initial, { type: 'import', recipe: null, files: [{ path: 'Badge.svg', content }] });
    const saved = serializeRecipe(mixed, 'wrapper');
    const document = JSON.parse(saved);
    expect(Object.keys(document.assets)).toEqual(['rectangle-2']);
    const svg = document.assets['rectangle-2'].svg;
    expect(svg).toContain('id="sun"');
    expect(svg).not.toMatch(/unused|circle|Badge|BB2244/);
    expect(document.layers[0].layers).toMatchObject([
      {
        type: 'group',
        name: 'Badge 2',
        layers: [
          { type: 'rectangle', center: [5, 5], radius: 2, transform: 'translate(4 8)' },
          { type: 'ellipse', center: [14, 20], paint: { fill: '#BB2244' } },
        ],
      },
      { type: 'image', name: 'Rectangle 2', asset: 'rectangle-2' },
    ]);
    const opened = edit(initial, await buildImportAction([{ path: 'icon.json', content: saved }]));
    const clean = edit(opened, { type: 'delete-layer', index: 2 });
    expect(JSON.parse(serializeRecipe(clean, 'wrapper'))).not.toHaveProperty('assets');
    expect(await checkRecipe(clean)).toMatchObject({ ok: true });
  });

  it('styles matching fields and renders one glass surface after saving an editable group', async () => {
    const targets = [0, 1, 2].map((layer) => ({ layer }));
    const painted = edit(loaded, {
      type: 'style-range',
      targets: targets.map((t) => ({ ...t, field: 0 })),
      edit: { type: 'set-color', target: { design: 'default', slot: 'svg', layer: 0, index: 0 }, color: '#66CCEE' },
    });
    expect(getLayers(painted).every((layer) => layer.type !== 'group' && layer.src?.includes('#66CCEE'))).toBe(true);
    expect(edit(painted, { type: 'undo' }).config).toEqual(loaded.config);
    const glazed = edit(painted, {
      type: 'style-range',
      targets,
      edit: { type: 'update-glass', index: 0, glass: { enabled: true, shadow: { value: 35 } } },
    });
    const saved = serializeRecipe(glazed, 'wrapper');
    const reopened = edit(initial, await buildImportAction([{ path: 'icon.json', content: saved }]));
    expect(getLayers(reopened)).toHaveLength(3);
    const result = await checkRecipe(reopened);
    if (!result.ok) {
      throw new Error(result.message);
    }
    const variant = deriveRenderVariant(result.resolved, { size: 256 });
    expect(variant.recipe.layers).toHaveLength(1);
    expect(variant.recipe.layers?.[0]).toMatchObject({
      layout: { scale: 72 },
      liquidGlass: { enabled: true, shadow: { value: 35 } },
    });
    const bundle = exportAppleIconBundle(result.resolved, 'ios');
    expect(bundle.iconJson.groups).toHaveLength(1);
    expect(bundle.iconJson.groups[0]?.layers.map((item) => item.name)).toEqual(['Bottom', 'Middle', 'Top']);
    const layer = variant.recipe.layers?.[0];
    expect(layer?.type !== 'group' && layer?.src?.match(/#66CCEE/g)).toHaveLength(3);
    expect(edit(glazed, { type: 'undo' }).config).toEqual(painted.config);
  });

  it('shares glass in Dark only and keeps a different material on a single path', async () => {
    const dark = edit(
      loaded,
      { type: 'add-variant', preset: 'dark' },
      {
        type: 'style-range',
        targets: [0, 1, 2].map((layer) => ({ layer })),
        edit: { type: 'update-glass', index: 0, glass: { enabled: true } },
      },
    );
    const result = await checkRecipe(dark);
    if (!result.ok) {
      throw new Error(result.message);
    }
    expect(deriveRenderVariant(result.resolved, { size: 256, design: 'default' }).recipe.layers).toHaveLength(3);
    expect(deriveRenderVariant(result.resolved, { size: 256, variant: 'dark' }).recipe.layers).toHaveLength(1);
    const changed = await checkRecipe(edit(dark, { type: 'update-glass', index: 1, glass: { enabled: false } }));
    if (!changed.ok) {
      throw new Error(changed.message);
    }
    const variant = deriveRenderVariant(changed.resolved, { size: 256, variant: 'dark' });
    expect(variant.recipe.layers).toHaveLength(3);
    expect(variant.recipe.layers?.[1]).toMatchObject({ liquidGlass: { enabled: false } });
  });

  it('moves and duplicates folders as units without losing Dark or Mono overrides', async () => {
    const edited = edit(
      loaded,
      { type: 'add-variant', preset: 'monochrome' },
      { type: 'update-layout', index: 1, layout: { x: 12 } },
      { type: 'add-variant', preset: 'dark' },
      { type: 'update-layout', index: 2, layout: { scale: 30 } },
      { type: 'select-variant', id: 'default' },
      { type: 'edit-range', range, command: 'duplicate' },
    );
    expect(edited.config.layerGroups).toHaveLength(2);
    const moved = edit(edited, { type: 'edit-range', range, command: 'lower' });
    expect(getLayers(moved).slice(0, 3)).toEqual(getLayers(loaded));
    expect(moved.range).toEqual({ start: 3, count: 3 });
    for (const start of [0, 3]) {
      expect(moved.config.variants?.dark?.design?.recipe.layers?.[start + 2]).toMatchObject({ layout: { scale: 30 } });
      expect(moved.config.variants?.monochrome?.monoLayers?.[start + 1]?.layout?.x).toBe(12);
    }
    const removed = edit(moved, { type: 'edit-range', range, command: 'delete' });
    expect(removed.config.layerGroups).toMatchObject([range]);
    expect(await checkRecipe(removed)).toMatchObject({ ok: true });
    expect(edit(removed, { type: 'undo' }).config).toEqual(moved.config);
  });
  it('preserves hidden children and linked visibility when toggling a whole folder', () => {
    const toggle = { type: 'edit-range', range, command: 'visibility' } as const;
    const hidden = edit(loaded, { type: 'toggle-layer-visibility', index: 1 }, toggle);
    expect(getLayers(hidden).every((layer) => layer.visible === false)).toBe(true);
    const restored = edit(hidden, toggle);
    expect(getLayers(restored).map((layer) => layer.visible !== false)).toEqual([true, false, true]);
    const linked = edit(
      restored,
      { type: 'add-variant', preset: 'dark' },
      toggle,
      toggle,
      { type: 'add-variant', preset: 'monochrome' },
      toggle,
      toggle,
    );
    expect(linked.config.variants?.dark?.design?.overrides?.layers.flat() ?? []).toEqual([]);
    expect(linked.config.monoLayers?.every((layer) => layer.visible === undefined)).toBe(true);
  });

  it('keeps grouping independent of paint order and records a whole transform in one undo step', () => {
    const ungrouped = edit(loaded, { type: 'edit-range', range, command: 'ungroup' });
    expect(ungrouped.config.layerGroups).toBeUndefined();
    const grouped = edit(ungrouped, { type: 'select-range', range }, { type: 'edit-range', range, command: 'group' });
    expect(grouped.config.recipe).toEqual(loaded.config.recipe);
    const moved = edit(grouped, {
      type: 'transform-range',
      layouts: new Map([0, 1, 2].map((i) => [i, { x: 10, y: -20, scale: 55 }])),
    });
    expect(getLayers(moved).every((layer) => layer.type !== 'group' && layer.layout?.x === 10)).toBe(true);
    expect(edit(moved, { type: 'undo' }).config).toEqual(grouped.config);
    const two = edit(moved, { type: 'delete-layer', index: 1 });
    expect(two.config.layerGroups).toMatchObject([{ start: 0, count: 2 }]);
    expect(edit(two, { type: 'delete-layer', index: 0 }).config.layerGroups).toBeUndefined();
  });
  it('groups only the chosen shapes and preserves nested folders when moving, copying and reopening', async () => {
    const selection = toggleSelection(0, undefined, { start: 2, count: 1 });
    if (!selection) {
      throw new Error('Expected a non-contiguous selection');
    }
    const inner = { start: 0, count: 2 };
    const nested = edit(
      loaded,
      { type: 'select-range', range: selection },
      { type: 'edit-range', command: 'group', range: selection },
      { type: 'rename-group', start: 0, count: 2, name: 'Edges' },
    );
    expect(getLayers(nested).map((item) => item.name)).toEqual(['Bottom', 'Top', 'Middle']);
    expect(nested.config.layerGroups).toMatchObject([
      { ...range, name: 'Stack' },
      { ...inner, name: 'Edges' },
    ]);
    const copy = edit(nested, { type: 'edit-range', command: 'duplicate', range });
    const moved = edit(copy, { type: 'move-range', range, target: { start: 3, count: 3 }, placement: 'after' });
    expect(getLayers(moved).map((item) => item.name)).toEqual([
      'Bottom',
      'Top',
      'Middle',
      'Bottom Copy',
      'Top Copy',
      'Middle Copy',
    ]);
    expect(moved.config.layerGroups).toMatchObject([range, inner, { start: 3, count: 3 }, { start: 3, count: 2 }]);
    const reopened = edit(
      initial,
      await buildImportAction([{ path: 'icon.json', content: serializeRecipe(moved, 'wrapper') }]),
    );
    expect(reopened.config.layerGroups).toEqual(moved.config.layerGroups);
    expect(await checkRecipe(reopened)).toMatchObject({ ok: true });
    expect(edit(moved, { type: 'undo' }).config).toEqual(copy.config);
  });

  it('moves a child across a folder boundary even when its stack position does not change', () => {
    const last = { start: 2, count: 1 };
    const outside = edit(loaded, { type: 'move-range', range: last, target: range, placement: 'after' });
    expect(outside.config.layerGroups).toMatchObject([{ start: 0, count: 2 }]);
    expect(getLayers(outside)).toEqual(getLayers(loaded));
    const inside = edit(outside, {
      type: 'move-range',
      range: last,
      target: { start: 0, count: 2 },
      placement: 'inside',
    });
    expect(inside.config.layerGroups).toEqual(loaded.config.layerGroups);
    expect(edit(inside, { type: 'move-range', range, target: last, placement: 'before' })).toBe(inside);
    const locked = edit(inside, { type: 'toggle-lock', index: 2 });
    expect(edit(locked, { type: 'move-range', range: last, target: range, placement: 'after' })).toBe(locked);
  });

  it('duplicates and deletes a non-contiguous selection without touching the intervening layer', () => {
    const sparse = selectionRange([2, 0]);
    if (!sparse) {
      throw new Error('Expected a selection');
    }
    const selected = edit(loaded, { type: 'select-range', range: sparse });
    const copies = edit(selected, { type: 'edit-range', command: 'duplicate', range: sparse });
    expect(getLayers(copies).map((item) => item.name)).toEqual(['Bottom Copy', 'Top Copy', 'Bottom', 'Middle', 'Top']);
    expect(copies.range).toEqual({ start: 0, count: 2 });
    expect(copies.config.layerGroups).toMatchObject([{ start: 0, count: 5 }]);
    const deleted = edit(selected, { type: 'edit-range', command: 'delete', range: sparse });
    expect(getLayers(deleted)).toEqual([getLayers(loaded)[1]]);
    expect(deleted.config.layerGroups).toBeUndefined();
    expect(edit(deleted, { type: 'undo' }).range).toEqual(sparse);
  });

  it('copies shapes from distinct folders beside both source folders', async () => {
    const folders = edit(loaded, { type: 'edit-range', range, command: 'duplicate' });
    const selection = selectionRange([1, 5]);
    if (!selection) {
      throw new Error('Expected two selected shapes');
    }
    const copies = edit(folders, { type: 'edit-range', range: selection, command: 'duplicate' });
    expect(copies.config.layerGroups).toMatchObject([
      { start: 2, count: 3 },
      { start: 5, count: 3 },
    ]);
    expect(getLayers(copies).slice(2)).toEqual(getLayers(folders));
    expect(
      getLayers(copies)
        .slice(0, 2)
        .map((layer) => layer.name),
    ).toEqual(['Middle Copy Copy', 'Top Copy 2']);
    expect(await checkRecipe(copies)).toMatchObject({ ok: true });
  });

  it('leaves an inseparable composite intact and rejects overlapping folder ranges', async () => {
    const opaque = edit(initial, {
      type: 'import',
      recipe: null,
      files: [{ ...stack, content: stack.content.replace('<svg ', '<svg opacity=".35" ') }],
    });
    expect(getLayers(opaque)).toHaveLength(1);
    expect(opaque.range).toBeUndefined();
    const config = {
      ...loaded.config,
      layerGroups: [
        { name: 'First', start: 0, count: 2 },
        { name: 'Second', start: 1, count: 2 },
      ],
    };
    await expect(buildImportAction([{ path: 'icon.json', content: JSON.stringify(config) }])).rejects.toThrow(
      /overlap/,
    );
  });
});

it('duplicates and moves only the selected layers in one undo step', () => {
  const moved = edit(loaded, {
    type: 'duplicate-drag',
    range: { start: 0, count: 2, indices: [0, 2] },
    layouts: new Map([
      [0, { x: 10 }],
      [2, { x: -15 }],
    ]),
  });
  expect(getLayers(moved).slice(0, 2)).toMatchObject([
    { name: 'Bottom Copy', layout: { x: 10 } },
    { name: 'Top Copy', layout: { x: -15 } },
  ]);
  expect(getLayers(moved).slice(2)).toEqual(getLayers(loaded));
  expect(edit(moved, { type: 'undo' }).config).toEqual(loaded.config);
});

it('resets one variant at a time and undoes a reset independently', () => {
  const changed = edit(
    loaded,
    { type: 'add-variant', preset: 'dark' },
    { type: 'update-layout', index: 1, layout: { rotation: 20 } },
    { type: 'add-variant', preset: 'monochrome' },
    { type: 'update-layout', index: 0, layout: { rotation: 45 } },
  );
  const mono = edit(changed, { type: 'reset-variant' });
  expect(mono.config.monoLayers).toEqual([]);
  expect(mono.config.variants?.dark?.design?.recipe.layers?.[1]).toMatchObject({ layout: { rotation: 20 } });
  expect(edit(mono, { type: 'undo' }).config.monoLayers?.[0]).toMatchObject({ layout: { rotation: 45 } });
  const dark = edit(changed, { type: 'select-variant', id: 'dark' }, { type: 'reset-variant' });
  expect(dark.config.dark?.overrides?.layers.flat()).toEqual([]);
  expect(dark.config.variants?.monochrome?.monoLayers).toEqual(changed.config.monoLayers);
  expect(dark.config.recipe).toEqual(loaded.config.recipe);
});
