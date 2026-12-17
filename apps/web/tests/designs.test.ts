import { deriveMonochromeSvg, resolveRecipeFromMemory } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { DefaultPreset, getPreset, ShapeSvgs } from '#presets/presets';
import { checkRecipe } from '#studio/validation';
import { monoRecipe } from '#studio/mono';
import { changedProperties } from '#studio/layer-properties';
import { buildImportAction } from '#studio/import';
import { createStudioState, serializeRecipe, studioReducer } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

const glass = getPreset('glass-layers');
if (!glass) {
  throw new Error('Missing Glass Layers');
}
const initial = createStudioState(glass);
const dark = { type: 'add-variant', preset: 'dark' } as const;
const light = { type: 'select-variant', id: 'default' } as const;
const mono = { type: 'add-variant', preset: 'monochrome' } as const;
const enableMono = { type: 'update-target', target: 'android', patch: { monochrome: 'monochrome' } } as const;
const disableMono = { type: 'update-target', target: 'android', patch: { monochrome: undefined } } as const;
const selectDark = { type: 'select-variant', id: 'dark' } as const;
const selectMono = { type: 'select-variant', id: 'monochrome' } as const;
const add = { type: 'add-layer', name: 'Moon', file: { path: 'moon.svg', content: ShapeSvgs.circle } } as const;

function edit(state: StudioState, ...actions: Array<StudioAction>) {
  return actions.reduce(studioReducer, state);
}
async function reopen(state: StudioState) {
  const action = await buildImportAction([{ path: 'icon.json', content: serializeRecipe(state, 'wrapper') }]);
  return studioReducer(createStudioState(DefaultPreset), action);
}

describe('Default property resets', () => {
  it('restores only the selected field after reordering and respects Dark overrides and undo', () => {
    const edited = edit(
      initial,
      { type: 'update-layout', index: 0, layout: { scale: 172, x: 38 } },
      { type: 'update-glass', index: 0, glass: { blur: { value: 75 } } },
      dark,
      { type: 'update-layout', index: 0, layout: { scale: 62 } },
      light,
      { type: 'move-layer', index: 0, offset: 1 },
    );
    expect(changedProperties(edited, 1)).toContain('layout.scale');
    const reset = edit(
      edited,
      { type: 'reset-property', index: 1, property: 'layout.scale' },
      { type: 'reset-property', index: 1, property: 'liquidGlass.blur.value' },
    );
    expect(reset.config.recipe.layers?.[1]).toMatchObject({
      name: 'Accent',
      layout: { x: 38 },
      liquidGlass: { blur: { value: 40 } },
    });
    expect(changedProperties(reset, 1)).toEqual(new Set(['layout.x']));
    expect(reset.config.variants?.dark?.design?.recipe.layers?.[1]).toMatchObject({
      layout: { x: 38, scale: 62 },
      liquidGlass: { blur: { value: 40 } },
    });
    expect(edit(reset, { type: 'undo' }).config.recipe.layers?.[1]).toMatchObject({
      liquidGlass: { blur: { value: 75 } },
    });
  });

  it('uses the replacement artwork for SVG resets and detaches just the affected variable', () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="6" fill="#123456" stroke="#000000" stroke-width="1"/></svg>';
    const edited = edit(
      initial,
      add,
      { type: 'replace-image', index: 0, file: { path: 'new.svg', content: svg } },
      { type: 'add-variable', name: 'Accent', color: '#FDFDFD' },
      {
        type: 'set-color',
        target: { design: 'default', layer: 0, slot: 'svg', index: 0 },
        color: '#FDFDFD',
        svg,
        variable: 0,
      },
      {
        type: 'set-color',
        target: { design: 'default', layer: 0, slot: 'svg', index: 1 },
        color: '#FDFDFD',
        svg,
        variable: 0,
      },
    );
    expect(changedProperties(edited, 0)).toContain('svg.0');
    const reset = edit(
      edited,
      { type: 'reset-property', index: 0, property: 'svg.0' },
      { type: 'update-variable', index: 0, color: '#FF0000' },
    );
    expect(reset.config.recipe.layers?.[0]).toMatchObject({
      src: expect.stringContaining('fill="#123456" stroke="#FF0000" stroke-width="1"'),
    });
    expect(changedProperties(reset, 0)).not.toContain('svg.0');
    expect(changedProperties(reset, 0)).toContain('svg.1');
  });
});

describe('Shared layers and dark overrides', () => {
  it('opens Dark without exporting a redundant design and shares the complete stack', () => {
    const state = edit(
      initial,
      dark,
      add,
      { type: 'rename-layer', index: 0, name: 'Sun' },
      { type: 'move-layer', index: 0, offset: 1 },
    );
    expect(state.design).toBe('dark');
    expect(JSON.parse(serializeRecipe(state, 'wrapper')).variants.dark).toEqual({ name: 'Dark' });
    expect(state.config.recipe.layers?.map((layer) => layer.name)).toEqual(['Accent', 'Sun', 'Symbol']);
    const changed = edit(
      state,
      { type: 'update-layout', index: 1, layout: { x: 10 } },
      { type: 'duplicate-layer', index: 1 },
      { type: 'delete-layer', index: 0 },
      light,
      { type: 'move-layer', index: 1, offset: 1 },
    );
    expect(changed.config.recipe.layers?.map((l) => l.name)).toEqual(['Sun Copy', 'Symbol', 'Sun']);
    expect(changed.config.variants?.dark?.design?.recipe.layers).toMatchObject([
      { name: 'Sun Copy', layout: { x: 10 } },
      { name: 'Symbol' },
      { name: 'Sun', layout: { x: 10 } },
    ]);
    expect(changed.config.recipe.layers?.[0]).not.toHaveProperty('layout.x');
  });
  it('inherits unrelated properties and resets each edited field after a save and reload', async () => {
    const saved = await reopen(
      edit(
        initial,
        dark,
        { type: 'update-layout', index: 0, layout: { x: 17 } },
        { type: 'update-glass', index: 0, glass: { blur: { value: 17 } } },
        { type: 'update-layer', index: 0, patch: { opacity: 90 } },
      ),
    );
    const state = edit(
      saved,
      { type: 'update-layer', index: 0, patch: { opacity: 34 } },
      { type: 'update-layout', index: 0, layout: { x: 12, y: 20 } },
      { type: 'update-glass', index: 0, glass: { blur: { enabled: false, value: 56 } } },
    );
    expect(state.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      layout: { x: 17, y: 20 },
      opacity: 90,
      liquidGlass: { blur: { enabled: false, value: 17 } },
    });
    const inherited = edit(state, selectDark, { type: 'inherit-property', index: 0, property: 'layout.x' });
    expect(inherited.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      layout: { x: 12, y: 20 },
      opacity: 90,
    });
    const all = edit(
      inherited,
      { type: 'inherit-property', index: 0, property: 'opacity' },
      { type: 'inherit-property', index: 0, property: 'liquidGlass.blur.value' },
    );
    expect(JSON.parse(serializeRecipe(all, 'wrapper')).variants.dark).toEqual({ name: 'Dark' });
    expect(edit(all, { type: 'undo' }).config.dark?.overrides?.layers[0]).toContain('liquidGlass.blur.value');
  });
  it('edits either fill in either view and resets the Dark background independently', async () => {
    const bg = { colors: ['#121212', '#141414'] } as const;
    const state = edit(
      initial,
      dark,
      { type: 'set-background', design: 'dark', background: bg },
      { type: 'toggle-layer-visibility', index: 0 },
      { type: 'set-background', design: 'default', background: { colors: ['#AA8822', '#55BBCC'] } },
    );
    expect(state.config.variants?.dark?.design?.recipe.background).toEqual(bg);
    expect(state.config.variants?.dark?.design?.recipe.layers?.[0]?.visible).toBe(false);
    expect(state.config.recipe.layers?.[0]?.visible).toBeUndefined();
    const inherited = edit(await reopen(state), selectDark, { type: 'inherit-background' });
    expect(inherited.config.variants?.dark?.design?.recipe.background).toEqual(state.config.recipe.background);
  });
  it('tracks SVG colors separately from stroke width and linked variables', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#FFFFFF" stroke="#AA22FF" stroke-width="1"/></svg>';
    const state = edit(
      createStudioState(DefaultPreset),
      { type: 'import', recipe: null, files: [{ path: 'mark.svg', content: svg }] },
      { type: 'add-variable', name: 'Brand', color: '#112233' },
      dark,
      {
        type: 'set-color',
        target: { design: 'dark', slot: 'svg', layer: 0, index: 0 },
        color: '#112233',
        variable: 0,
        svg,
      },
      light,
      { type: 'set-stroke-width', layer: 0, index: 2, width: 6, svg },
    );
    expect(state.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      src: expect.stringContaining('fill="#112233" stroke="#AA22FF" stroke-width="6"'),
    });
    const reset = edit(await reopen(state), selectDark, { type: 'inherit-property', index: 0, property: 'svg.0' });
    expect(reset.config.colorVariables?.[0]?.bindings).toEqual([]);
    expect(reset.config.dark?.overrides?.layers.flat()).toEqual([]);
  });
});
describe('Monochrome', () => {
  it('edits Mono before enabling export and leaves the active view alone when enabling it', async () => {
    const edited = edit(initial, mono, { type: 'update-layout', index: 0, layout: { x: 40 } });
    const restored = await reopen(edit(edited, disableMono));
    const off = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(restored, 'wrapper'), new Map()));
    expect(deriveMonochromeSvg(off).svg).toBeNull();
    const enabled = edit(restored, dark, enableMono);
    expect(enabled.design).toBe('dark');
    expect(monoRecipe(edit(enabled, selectMono).config).layers[0]).toMatchObject({ layout: { x: 40 } });
    expect(edit(restored, enableMono).design).toBe('default');
  });
  it('combines visible layers and saves independent overrides without changing the color icon', async () => {
    const enabled = edit(initial, mono);
    expect(enabled.config.assets).toEqual(initial.config.assets);
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(enabled, 'wrapper'), new Map()));
    expect(deriveMonochromeSvg(resolved).svg).toContain('<circle');
    expect(deriveMonochromeSvg(resolved).svg).toContain('<path');
    const edited = edit(
      enabled,
      { type: 'toggle-layer-visibility', index: 0 },
      { type: 'update-layout', index: 1, layout: { x: 17 } },
    );
    expect(edited.config.recipe).toBe(initial.config.recipe);
    expect(edited.config.dark).toBe(initial.config.dark);
    const restored = await reopen(edited);
    expect(monoRecipe(edit(restored, selectMono).config).layers).toMatchObject([
      { visible: false },
      { layout: { x: 17 } },
    ]);
    const saved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(restored, 'wrapper'), new Map()));
    expect(deriveMonochromeSvg(saved).svg).not.toContain('<circle');
    const disabled = edit(edited, disableMono);
    expect(disabled.design).toBe('mono');
    const off = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(disabled, 'wrapper'), new Map()));
    expect(deriveMonochromeSvg(off).svg).toBeNull();
    expect(edit(disabled, enableMono).config.monoLayers).toEqual(edited.config.monoLayers);
  });

  it('keeps Mono links and explicit values tied to their own layers through stack edits', () => {
    const state = edit(
      initial,
      mono,
      { type: 'override-property', property: 'layout.scale', index: 0, scale: 100 },
      { type: 'toggle-layer-visibility', index: 0 },
      light,
      { type: 'update-layout', index: 0, layout: { scale: 55, x: 10 } },
      { type: 'move-layer', index: 0, offset: 1 },
      add,
      selectMono,
    );
    expect(monoRecipe(state.config).layers[2]).toMatchObject({
      name: 'Accent',
      visible: false,
      layout: { scale: 100, x: 10 },
    });
    const relinked = edit(
      state,
      { type: 'inherit-property', index: 2, property: 'layout.scale' },
      { type: 'inherit-property', index: 2, property: 'visible' },
      { type: 'delete-layer', index: 1 },
    );
    expect(monoRecipe(relinked.config).layers[1]).toMatchObject({ name: 'Accent', layout: { scale: 55, x: 10 } });
    expect(monoRecipe(relinked.config).layers[1]?.visible).not.toBe(false);
    expect(edit(relinked, { type: 'update-layer', index: 0, patch: { opacity: 20 } })).toBe(relinked);
  });

  it('reports an empty silhouette without disabling the controls for hidden layers', async () => {
    const hidden = edit(createStudioState(DefaultPreset), add, mono, {
      type: 'toggle-layer-visibility',
      index: 0,
    });
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(hidden, 'wrapper'), new Map()));
    expect(deriveMonochromeSvg(resolved)).toMatchObject({
      svg: null,
      warnings: [expect.stringContaining('show at least one layer')],
    });
    expect(hidden.design).toBe('mono');
    expect(edit(hidden, { type: 'undo' }).config.monoLayers).toEqual([]);
  });

  it('keeps Mono available without layers and restores export on undo', () => {
    const empty = createStudioState(DefaultPreset);
    const preview = edit(empty, mono);
    expect(preview.design).toBe('mono');
    expect(preview.config.recipe).toBe(empty.config.recipe);
    const state = edit(preview, add);
    const deleted = edit(state, { type: 'delete-layer', index: 0 });
    expect(deleted.design).toBe('mono');
    expect(deleted.config.targets?.android?.monochrome).toBe('monochrome');
    const restored = edit(deleted, { type: 'undo' });
    expect(restored.design).toBe('mono');
    expect(restored.config.androidThemed).toBe('logo');
    expect(monoRecipe(state.config).layers[0]?.name).toBe('Moon');
    expect(
      edit(state, { type: 'set-background', design: 'dark', background: { colors: ['#123456', '#456789'] } }),
    ).toBe(state);
  });
});

describe('Named variants', () => {
  it('updates assignments through rename and reorder and clears them on deletion in one undo step', async () => {
    const assigned = edit(
      initial,
      { type: 'add-variant', preset: 'dark' },
      { type: 'update-target', target: 'pwa', patch: { standard: 'dark', maskable: 'dark', appleTouch: 'dark' } },
      { type: 'update-target', target: 'web', patch: { variant: 'dark' } },
      { type: 'add-export' },
      { type: 'update-export', index: 0, patch: { variant: 'dark' } },
      { type: 'add-variant', preset: 'new' },
      { type: 'rename-variant', id: 'dark', name: 'Night Sky' },
      { type: 'move-variant', id: 'night-sky', to: 1 },
    );
    const restored = await reopen(assigned);
    expect(Object.keys(restored.config.variants ?? {})).toEqual(['variant', 'night-sky']);
    expect(restored.config.variants?.['night-sky']?.name).toBe('Night Sky');
    expect(restored.config.targets?.web?.variant).toBe('night-sky');
    expect(restored.config.targets?.ios?.dark).toBe('night-sky');
    expect(restored.config.targets?.pwa).toMatchObject({
      standard: 'night-sky',
      maskable: 'night-sky',
      appleTouch: 'night-sky',
    });
    expect(restored.config.output?.exports?.[0]?.variant).toBe('night-sky');
    const active = edit(restored, { type: 'select-variant', id: 'night-sky' });
    const deleted = edit(active, { type: 'delete-variant', id: 'night-sky' });
    expect(deleted.variantId).toBe('default');
    expect(serializeRecipe(deleted, 'wrapper')).not.toContain('"dark"');
    expect(await checkRecipe(deleted)).toMatchObject({ ok: true });
    const undone = edit(deleted, { type: 'undo' });
    expect(undone.variantId).toBe('night-sky');
    expect(undone.config).toEqual(active.config);
    expect(edit(undone, { type: 'redo' }).config).toEqual(deleted.config);
  });

  it('tracks the active variant, collisions and Android assignments across rename and undo', async () => {
    const base = edit(initial, dark, { type: 'rename-variant', id: 'dark', name: 'Café Contrast' }, mono);
    const renamed = edit(base, { type: 'rename-variant', id: 'monochrome', name: 'Cafe / Contrast' });
    expect(renamed.variantId).toBe('cafe-contrast-2');
    expect(renamed.config.targets?.android?.monochrome).toBe('cafe-contrast-2');
    expect(renamed.config.targets?.ios?.dark).toBe('cafe-contrast');
    expect(renamed.design).toBe('mono');
    expect(edit(renamed, { type: 'undo' }).variantId).toBe('monochrome');
    const reopened = await reopen(edit(renamed, { type: 'move-variant', id: 'cafe-contrast-2', to: 0 }));
    expect(Object.keys(reopened.config.variants ?? {})).toEqual(['cafe-contrast-2', 'cafe-contrast']);
    expect(reopened.config.targets?.android?.monochrome).toBe('cafe-contrast-2');
    const reserved = edit(renamed, { type: 'rename-variant', id: 'cafe-contrast-2', name: 'default!' });
    expect(reserved.variantId).toBe('default-2');
  });

  it('rewrites old and swapped keys once when opening a recipe', async () => {
    const document = {
      $version: 1,
      layers: [],
      variants: { sun: { name: 'Moon' }, moon: { name: 'Sun' }, variant: { name: 'Logo' } },
      targets: { pwa: { standard: 'sun', maskable: 'moon' } },
      output: { exports: [{ file: 'logo.svg', variant: 'variant' }] },
    };
    const action = await buildImportAction([{ path: 'icon.json', content: JSON.stringify(document) }]);
    const opened = edit(initial, action);
    expect(Object.keys(opened.config.variants ?? {})).toEqual(['moon', 'sun', 'logo']);
    expect(opened.config.targets?.pwa).toEqual({ standard: 'moon', maskable: 'sun' });
    expect(opened.config.output?.exports?.[0]?.variant).toBe('logo');
    expect(serializeRecipe(await reopen(opened), 'wrapper')).toEqual(serializeRecipe(opened, 'wrapper'));
  });

  it('duplicates only overrides and follows future Default edits without coupling siblings', async () => {
    const linked = edit(
      initial,
      { type: 'add-variable', name: 'Brand', color: '#112233' },
      { type: 'add-variant', preset: 'transparent' },
      { type: 'update-layout', index: 0, layout: { x: 25 } },
      {
        type: 'set-color',
        target: { design: 'dark', slot: 'background', fallback: true },
        color: '#112233',
        variable: 0,
      },
      { type: 'add-variant', preset: 'duplicate' },
      { type: 'update-layout', index: 0, layout: { x: 50 } },
      { type: 'add-variant', preset: 'new' },
      { type: 'update-variable', index: 0, color: '#445566', name: 'Accent' },
      light,
      { type: 'update-layout', index: 0, layout: { x: 1, y: 80 } },
    );
    const restored = await reopen(linked);
    const original = restored.config.variants?.transparent;
    const copy = restored.config.variants?.['transparent-copy'];
    expect(original?.design?.recipe.layers?.[0]).toMatchObject({ layout: { x: 25, y: 80 } });
    expect(copy?.design?.recipe.layers?.[0]).toMatchObject({ layout: { x: 50, y: 80 } });
    expect(restored.config.variants?.variant?.design?.recipe.layers?.[0]).toMatchObject({ layout: { x: 1, y: 80 } });
    for (const variant of [original, copy]) {
      expect(variant?.design?.recipe.background).toEqual({ colors: ['#00000000', '#00000000'] });
      expect(variant?.design?.fallback).toEqual({ colors: ['#445566', '#445566'] });
      expect(variant?.bindings?.[0]?.name).toBe('Accent');
    }
    const selected = edit(restored, { type: 'select-variant', id: 'transparent-copy' });
    expect(selected.past).toBe(restored.past);
    expect(serializeRecipe(selected, 'wrapper')).toEqual(serializeRecipe(restored, 'wrapper'));
    expect(edit(selected, light).config).toBe(restored.config);
  });
});
