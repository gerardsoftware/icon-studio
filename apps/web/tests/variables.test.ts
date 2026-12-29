import {
  composeVectorFavicon,
  deriveMonochromeSvg,
  listSvgStyles,
  resolveRecipeFromMemory,
} from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { describe, expect, it } from 'vite-plus/test';

import { DefaultPreset, ShapeSvgs, Shapes } from '#presets/presets';
import { buildImportAction } from '#studio/import';
import { createStudioState, getLayers, serializeRecipe, studioReducer } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

const Svg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#fff" stroke="#fff" stroke-width="2"/></svg>';
const empty = createStudioState(DefaultPreset);
const brand = { type: 'add-variable', name: 'Brand', color: '#BA1234' } as const;
const link = {
  type: 'set-color',
  target: { design: 'default', layer: 0, slot: 'svg', index: 0 },
  variable: 0,
  color: '#FFFFFF',
  svg: Svg,
} as const;

function edit(state: StudioState, ...actions: ReadonlyArray<StudioAction>) {
  return actions.reduce(studioReducer, state);
}
function upload(svg = Svg) {
  return edit(empty, { type: 'import', recipe: null, files: [{ path: 'mark.svg', content: svg }] });
}
function layerSource(state: StudioState, index = 0) {
  const layer = getLayers(state)[index];
  return layer?.type === 'group' ? undefined : layer?.src;
}

describe('Studio variants and color variables', () => {
  it('round trips a translucent variable, source style and separate fallback without changing layer opacity', async () => {
    const state = edit(
      upload(),
      brand,
      link,
      { type: 'update-variable', index: 0, color: '#05A48D80' },
      { type: 'set-color', target: { design: 'default', slot: 'background' }, variable: 0, color: '#05A48D80' },
      { type: 'set-color', target: { design: 'default', slot: 'background', fallback: true }, color: '#004455' },
    );
    const content = serializeRecipe(state, 'wrapper');
    expect(JSON.parse(content)).toMatchObject({
      variables: { Brand: '#05A48D80' },
      background: { fill: '$Brand', fallback: '#004455' },
    });
    const restored = edit(empty, await buildImportAction([{ path: 'icon.json', content }]));
    expect(layerSource(restored)).toContain('fill="#05A48D80"');
    const opaque = edit(restored, { type: 'update-variable', index: 0, color: '#113355' });
    expect(layerSource(opaque)).toContain('fill="#113355"');
    expect(getLayers(opaque)[0]?.opacity).toBe(getLayers(state)[0]?.opacity);
  });

  it('keeps transparent paint editable after saving and restores an opaque color', async () => {
    const target = { design: 'default', layer: 0, slot: 'svg', index: 0 } as const;
    const clear = edit(upload(), { type: 'set-color', target, color: '#00000000', svg: Svg });
    const content = serializeRecipe(clear, 'wrapper');
    const restored = edit(empty, await buildImportAction([{ path: 'icon.json', content }]));
    expect(layerSource(restored)).toContain('fill="#00000000"');
    const painted = edit(restored, brand, link);
    expect(layerSource(painted)).toContain('fill="#BA1234"');
  });

  it('keeps transparent variants linked to the default gradient until a fallback is edited', async () => {
    const document = {
      $version: 1,
      variables: { Jade: '#05A48D', Dark: '#005C56' },
      background: {
        fill: {
          type: 'gradient',
          angle: 180,
          stops: [
            { offset: 0, color: '$Jade' },
            { offset: 1, color: '$Dark' },
          ],
        },
      },
      layers: [],
    };
    const initial = edit(empty, await buildImportAction([{ path: 'icon.json', content: JSON.stringify(document) }]));
    const transparent = edit(initial, { type: 'add-variant', preset: 'transparent' });
    const content = serializeRecipe(transparent, 'wrapper');
    expect(JSON.parse(content).variants.transparent.background).toEqual({ fill: '#00000000' });
    const reopened = edit(empty, await buildImportAction([{ path: 'icon.json', content }]), {
      type: 'update-variable',
      index: 0,
      color: '#112233',
    });
    expect(reopened.config.variants?.transparent?.design?.fallback).toBeUndefined();
    expect(reopened.config.recipe.background).toMatchObject({ stops: [{ color: '#112233' }, { color: '#005C56' }] });
    const customized = edit(
      reopened,
      { type: 'select-variant', id: 'transparent' },
      {
        type: 'set-color',
        target: { design: 'dark', slot: 'background-stop', index: 0, fallback: true },
        color: '#123456',
      },
    );
    expect(JSON.parse(serializeRecipe(customized, 'wrapper')).variants.transparent.background.fallback.stops).toEqual([
      { offset: 0, color: '#123456' },
      { offset: 1, color: '$Dark' },
    ]);
    const reset = edit(customized, { type: 'reset-fallback' });
    expect(JSON.parse(serializeRecipe(reset, 'wrapper')).variants.transparent.background).toEqual({
      fill: '#00000000',
    });
    const solid = edit(reset, {
      type: 'set-color',
      target: { design: 'dark', slot: 'background' },
      variable: 0,
      color: '#112233',
    });
    expect(JSON.parse(serializeRecipe(solid, 'wrapper')).variants.transparent.background).toEqual({ fill: '$Jade' });
    expect(serializeRecipe(edit(solid, { type: 'undo' }), 'wrapper')).toEqual(serializeRecipe(reset, 'wrapper'));
  });

  it('keeps native shape Fill and Stroke edits independent through a recipe round trip', async () => {
    const svg = ShapeSvgs.circle;
    const styled = edit(
      empty,
      { type: 'add-layer', name: 'Badge', shape: Shapes.circle, file: { path: 'circle.svg', content: svg } },
      { type: 'set-color', target: { design: 'default', layer: 0, slot: 'svg', index: 0 }, color: '#00CCAA', svg },
      { type: 'set-stroke-width', layer: 0, index: 2, width: 20, svg },
      { type: 'set-color', target: { design: 'default', layer: 0, slot: 'svg', index: 1 }, color: '#330011', svg },
    );
    const content = serializeRecipe(styled, 'wrapper');
    expect(JSON.parse(content).layers[0]).toMatchObject({
      type: 'ellipse',
      styles: { 0: '#00CCAA', 1: '#330011', 2: 20 },
    });
    const restored = edit(empty, await buildImportAction([{ path: 'icon.json', content }]));
    expect(layerSource(restored)).toContain('fill="#00CCAA" stroke="#330011" stroke-width="20"');
  });

  it('restores the edited SVG and its variable links after switching layer fills', async () => {
    const original = edit(upload(), brand, link, { type: 'set-stroke-width', layer: 0, index: 2, width: 5, svg: Svg });
    const solid = edit(original, {
      type: 'update-layer',
      index: 0,
      patch: { fill: { type: 'solid', color: '#334455' } },
    });
    const gradient = edit(solid, {
      type: 'update-layer',
      index: 0,
      patch: {
        fill: {
          type: 'gradient',
          stops: [
            { color: '#123456', offset: 0 },
            { color: '#ABCDEF', offset: 1 },
          ],
        },
      },
    });
    const restored = edit(gradient, { type: 'update-layer', index: 0, patch: { fill: undefined } });
    expect(serializeRecipe(restored, 'wrapper')).toBe(serializeRecipe(original, 'wrapper'));
    expect(edit(restored, { type: 'undo' }).config).toEqual(gradient.config);
    expect(edit(restored, { type: 'undo' }, { type: 'undo' }).config).toEqual(solid.config);

    const recolored = edit(restored, { type: 'update-variable', index: 0, color: '#00BBCC' });
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(recolored, 'wrapper'), new Map()));
    expect(composeVectorFavicon(resolved).svg).toContain('fill="#00BBCC" stroke="#fff" stroke-width="5"');
  });

  it('updates linked SVG colors across designs after a save and import, keeping literal colors in the native recipe', async () => {
    const initial = edit(
      upload(),
      brand,
      link,
      { type: 'add-variant', preset: 'dark' },
      { type: 'set-color', target: { design: 'dark', slot: 'background' }, color: '#000000', variable: 0 },
    );
    const content = serializeRecipe(initial, 'wrapper');
    const imported = edit(empty, await buildImportAction([{ path: 'icon.json', content }]));
    const edited = edit(imported, { type: 'update-variable', index: 0, name: 'Accent', color: '#009977' });
    const restored = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(edited, 'wrapper'), new Map()));
    expect(restored.config.variants?.dark?.design?.recipe.background).toEqual({ colors: ['#009977', '#009977'] });
    expect(restored.config.recipe.background).toEqual(DefaultPreset.config.recipe.background);
    expect(composeVectorFavicon(restored).svg).toContain('fill="#009977" stroke="#fff"');
    const native = serializeRecipe(edited, 'native');
    expect(native).not.toContain('colorVariables');
    expect(native).toContain('#009977');
    expect(JSON.parse(serializeRecipe(edited, 'wrapper'))).toMatchObject({
      variables: { Accent: '#009977' },
      variants: { dark: { background: { fill: '$Accent' } } },
      layers: [{ type: 'ellipse', center: [50, 50], width: 80, height: 80, styles: { 0: '$Accent' } }],
    });
    expect(edit(edited, { type: 'undo' }).config).toEqual(imported.config);
  });

  it('preserves distinct child variables and dark overrides inside a composite group', async () => {
    const variants = { dark: { name: 'Dark', layers: { dot: { fill: '$Accent', x: 12 }, bar: { opacity: 40 } } } };
    const content = JSON.stringify({
      $version: 1,
      variants,
      variables: { Brand: '#FF7755', Accent: '#AA00BB' },
      layers: [
        {
          type: 'group',
          composite: true,
          layers: [
            { type: 'ellipse', width: 100, height: 100, fill: '$Brand', id: 'dot' },
            { type: 'rectangle', width: 200, height: 200, fill: '$Accent', id: 'bar' },
          ],
        },
      ],
    });
    const opened = edit(empty, await buildImportAction([{ path: 'icon.json', content }]));
    const edited = edit(opened, { type: 'update-variable', index: 1, color: '#991133' });
    const saved = serializeRecipe(edited, 'wrapper');
    expect(JSON.parse(saved)).toMatchObject({
      variants,
      layers: [
        {
          layers: [
            { fill: '$Brand', id: 'dot' },
            { fill: '$Accent', id: 'bar' },
          ],
        },
      ],
    });
    const reopened = await Effect.runPromise(resolveRecipeFromMemory(saved, new Map()));
    expect(reopened.recipe.layers?.[0]).toMatchObject({
      layers: [{ fill: { color: '#FF7755' } }, { fill: { color: '#991133' } }],
    });
    expect(reopened.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      layers: [{ fill: { color: '#991133' }, layout: { x: 12 } }, { opacity: 40 }],
    });
  });

  it('keeps links on move and duplicate, detaches replacements, and removes unused asset references', () => {
    const state = edit(
      upload(),
      brand,
      link,
      { type: 'duplicate-layer', index: 0 },
      { type: 'move-layer', index: 1, offset: -1 },
      { type: 'rename-layer', index: 0, name: 'Logo' },
      { type: 'replace-image', index: 1, file: { path: 'second.svg', content: Svg } },
      { type: 'update-variable', index: 0, color: '#00BBCC' },
    );
    expect(state.config.assets?.foregroundLayer).toBe('Logo');
    expect(layerSource(state)).toContain('fill="#00BBCC" stroke="#fff"');
    expect(layerSource(state, 1)).toContain('fill="#fff" stroke="#fff"');
    expect(JSON.parse(serializeRecipe(state, 'wrapper'))).not.toHaveProperty('assets');
    expect(edit(state, { type: 'delete-layer', index: 0 }).config.colorVariables?.[0]?.bindings).toEqual([]);
  });

  it('drops deleted variants and inherits the current variable when creating a replacement', () => {
    const state = edit(
      upload(),
      brand,
      link,
      { type: 'add-variant', preset: 'dark' },
      { type: 'rename-layer', index: 0, name: 'Night' },
      { type: 'delete-variant', id: 'dark' },
      { type: 'update-variable', index: 0, color: '#AB9876' },
    );
    const saved = JSON.parse(serializeRecipe(state, 'wrapper'));
    expect(saved.variants).toBeUndefined();
    expect(saved).toMatchObject({ variables: { Brand: '#AB9876' }, layers: [{ styles: { 0: '$Brand' } }] });
    const restored = edit(state, { type: 'add-variant', preset: 'dark' });
    expect(restored.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      name: 'Night',
      src: expect.stringContaining('#AB9876'),
    });
    expect(restored.config.colorVariables?.[0]?.bindings).toHaveLength(1);
  });

  it('preserves a detached literal and removes unused links when a layer changes fill types', () => {
    const state = edit(
      upload(),
      brand,
      { type: 'update-layer', index: 0, patch: { fill: { type: 'solid', color: '#444444' } } },
      { type: 'set-color', target: { design: 'default', layer: 0, slot: 'fill' }, color: '#444444', variable: 0 },
      { type: 'set-color', target: { design: 'default', slot: 'top' }, color: '#444444', variable: 0 },
      { type: 'set-color', target: { design: 'default', slot: 'top' }, color: '#001122' },
      { type: 'update-variable', index: 0, color: '#FFAABB' },
    );
    expect(state.config.recipe.background).toMatchObject({ colors: ['#001122', '#315BDB'] });
    expect(getLayers(state)[0]).toMatchObject({ fill: { color: '#FFAABB' } });
    expect(edit(state, { type: 'delete-variable', index: 0 }).config.recipe).toEqual(state.config.recipe);
    expect(
      edit(state, { type: 'update-layer', index: 0, patch: { fill: undefined } }).config.colorVariables?.[0]?.bindings,
    ).toEqual([]);
  });

  it('keeps layer editing available in Mono while locking the background', async () => {
    const initial = upload();
    const mono = edit(
      initial,
      { type: 'add-variant', preset: 'dark' },
      { type: 'add-variant', preset: 'monochrome' },
      { type: 'set-background', background: { colors: ['#000000', '#000000'] } },
      { type: 'update-layout', index: 0, layout: { scale: 65 } },
    );
    expect(mono.design).toBe('mono');
    expect(mono.selected).toBe(0);
    expect(mono.config.recipe.background).toEqual(initial.config.recipe.background);
    expect(mono.config.recipe).toEqual(initial.config.recipe);
    expect(mono.config.monoLayers?.[0]).toMatchObject({ layout: { scale: 65 } });
    const restored = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(mono, 'wrapper'), new Map()));
    expect(deriveMonochromeSvg(restored).source).toBe('derived');
    expect(edit(mono, { type: 'update-target', target: 'android', patch: { monochrome: undefined } }).design).toBe(
      'mono',
    );
    expect(edit(initial, { type: 'add-variant', preset: 'monochrome' }).design).toBe('mono');
  });
});

describe('SVG styles', () => {
  it('edits declarations individually, preserving the gradient reference, opacity, and geometry', () => {
    const svg =
      '<svg viewBox="0 0 10 10"><!-- fill="red" --><style>.edge {stroke: blue; stroke-width: 2px}</style><defs><linearGradient id="g"><stop style="stop-color: #fff8;stop-opacity:.6"/></linearGradient></defs><path class="edge" fill="url(#g)" d="M1 1L8 8"/></svg>';
    expect(listSvgStyles(svg).map((field) => field.value)).toEqual(['blue', '2px', '#fff8']);
    const state = edit(
      upload(svg),
      { type: 'set-stroke-width', layer: 0, index: 1, width: 3, svg },
      { type: 'set-color', target: { design: 'default', layer: 0, slot: 'svg', index: 2 }, color: '#EE551188', svg },
    );
    expect(layerSource(state)).toBe(svg.replace('2px', '3px').replace('#fff8', '#EE551188'));
  });

  it('makes inherited fill and width explicit without changing unrelated attributes', () => {
    const svg = '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const filled = edit(upload(svg), brand, { ...link, svg }, { type: 'update-variable', index: 0, color: '#AB2345' });
    expect(layerSource(filled)).toContain('<ellipse cx="5" cy="5" rx="4" ry="4" fill="#AB2345"');
    const outline = svg.replace('<circle', '<circle stroke="red" fill="none"');
    const original = upload(outline);
    const source = layerSource(original) ?? '';
    const index = listSvgStyles(source).findIndex((field) => field.property === 'stroke-width');
    const stroked = edit(original, { type: 'set-stroke-width', layer: 0, index, width: 4, svg: source });
    expect(layerSource(stroked)).toContain('fill="none" stroke="red" stroke-width="4"');
  });
});

it('keeps stroke options on an open path through resets, color links and a variant width override', async () => {
  const svg =
    '<svg viewBox="0 0 24 24"><path d="M4 18L12 6L20 18" fill="none" stroke="#123456" stroke-width="2"/></svg>';
  const styled = edit(
    upload(svg),
    brand,
    { ...link, svg },
    { type: 'add-variant', preset: 'dark' },
    { type: 'set-stroke-width', layer: 0, index: 1, width: 4, svg },
    { type: 'select-variant', id: 'default' },
    { type: 'edit-shape', index: 0, change: { property: 'stroke-linecap', value: 'square' } },
    { type: 'edit-shape', index: 0, change: { property: 'stroke-linejoin', value: 'bevel' } },
    { type: 'edit-shape', index: 0, change: { property: 'stroke-opacity', value: 75 } },
    { type: 'edit-shape', index: 0, change: { property: 'stroke-opacity', value: 50 } },
  );
  expect(layerSource(styled)).toContain('stroke-opacity="0.5"');
  expect(layerSource(edit(styled, { type: 'undo' }))).not.toContain('stroke-opacity');
  const reset = edit(styled, { type: 'reset-property', index: 0, property: 'shape.paint.stroke-linejoin' });
  expect(layerSource(reset)).not.toContain('stroke-linejoin');
  expect(reset.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
    src: expect.stringContaining('stroke-width="4" stroke-linecap="square" stroke-opacity="0.5"'),
  });
  const content = serializeRecipe(reset, 'wrapper');
  const opened = edit(empty, await buildImportAction([{ path: 'icon.json', content }]));
  const updated = edit(opened, { type: 'update-variable', index: 0, color: '#AABBCC' });
  expect(layerSource(updated)).toContain(
    'stroke="#AABBCC" stroke-width="2" stroke-linecap="square" stroke-opacity="0.5"',
  );
  expect(updated.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
    src: expect.stringContaining('stroke-width="4" stroke-linecap="square" stroke-opacity="0.5"'),
  });
});

it('resizes a rectangle about its center and resets just the radius without losing its stroke', async () => {
  const svg = '<svg viewBox="0 0 40 40"><rect x="2" y="3" width="20" height="10" rx="2" fill="#ef1234"/></svg>';
  const state = edit(
    upload(svg),
    { type: 'set-stroke-width', layer: 0, index: 2, width: 1, svg },
    { type: 'edit-shape', index: 0, change: { property: 'width', value: 16 } },
    { type: 'edit-shape', index: 0, change: { property: 'height', value: 12 } },
    { type: 'edit-shape', index: 0, change: { property: 'radius', value: 4 } },
    { type: 'edit-shape', index: 0, change: { property: 'fill-opacity', value: 0 } },
  );
  expect(layerSource(state)).toContain('x="4" y="2" width="16" height="12" rx="4"');
  const reset = edit(state, { type: 'reset-property', index: 0, property: 'shape.radius' });
  const content = serializeRecipe(reset, 'wrapper');
  const opened = edit(empty, await buildImportAction([{ path: 'icon.json', content }]));
  expect(layerSource(opened)).toContain('width="16" height="12" rx="2"');
  expect(layerSource(opened)).toContain('stroke-width="1" fill-opacity="0"');
});
