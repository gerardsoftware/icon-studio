import { deriveRenderVariant, isTargetEnabled, resolveRecipeFromMemory } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { describe, expect, it } from 'vite-plus/test';

import { DefaultPreset, Presets, ShapeSvgs, getPreset } from '#presets/presets';
import { buildImportAction } from '#studio/import';
import {
  MaxHistory,
  canRedo,
  canUndo,
  createStudioState,
  getDesignConfig,
  getVariantConfig,
  getLayers,
  serializeRecipe,
  studioReducer,
} from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';
import { checkRecipe } from '#studio/validation';

// Glass Layers: layers [Accent, Symbol], foregroundLayer Symbol.
const LayeredPreset = getPreset('glass-layers');
if (!LayeredPreset) {
  throw new Error('Expected the Glass Layers preset');
}
const Initial = createStudioState(LayeredPreset);
const PngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

function apply(state: StudioState, ...actions: ReadonlyArray<StudioAction>) {
  return actions.reduce(studioReducer, state);
}

/** A slider drag on the top layer's opacity through `values`, then its release. */
function dragOpacity(...values: ReadonlyArray<number>): ReadonlyArray<StudioAction> {
  return [
    ...values.map((opacity): StudioAction => ({ type: 'update-layer', index: 0, patch: { opacity } })),
    { type: 'commit-history' },
  ];
}

function getLayerNames(state: StudioState) {
  return getLayers(state).map((layer) => layer.name);
}

describe('Studio designs', () => {
  it('retains the fallback fill while Dark switches between inherited transparency and an opaque fill', async () => {
    const clear = { colors: ['#00000000', '#00000000'] } as const;
    const solid = { colors: ['#222222', '#222222'] } as const;
    const day = apply(
      createStudioState(DefaultPreset),
      { type: 'set-background', background: clear },
      { type: 'set-background', fallback: true, background: solid },
    );
    const night = apply(day, { type: 'add-variant', preset: 'dark' });
    expect(getDesignConfig(night.config, 'dark').recipe.background).toEqual(clear);
    const edited = apply(night, { type: 'set-background', background: solid });
    const saved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(edited, 'wrapper'), new Map()));
    expect(saved.config.fallback).toEqual(solid);
    expect(saved.config.recipe.background).toEqual(clear);
    expect(getVariantConfig(saved.config, 'dark').recipe.background).toEqual(solid);
    const inherited = apply(edited, { type: 'inherit-background' });
    expect(getDesignConfig(inherited.config, 'dark').recipe.background).toEqual(clear);
    expect(getDesignConfig(apply(inherited, { type: 'undo' }).config, 'dark').recipe.background).toEqual(solid);
  });

  it('copies Default into an independently edited and exportable Dark design', async () => {
    const initial = apply(
      createStudioState(DefaultPreset),
      { type: 'import', recipe: null, files: [{ path: 'logo.svg', content: ShapeSvgs.circle }] },
      { type: 'add-variant', preset: 'dark' },
    );
    expect(initial.design).toBe('dark');
    expect(initial.config.variants?.dark?.design?.recipe.layers).toEqual(initial.config.recipe.layers);
    const edited = apply(
      initial,
      { type: 'replace-image', index: 0, file: { path: 'logo.svg', content: ShapeSvgs.spark } },
      { type: 'set-background', background: { colors: ['#333333', '#444444'] } },
    );
    expect(edited.config.recipe.layers?.[0]).toMatchObject({ src: ShapeSvgs.circle });
    expect(edited.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({ src: ShapeSvgs.spark });
    expect(edited.config.variants?.dark?.design?.recipe.background).toEqual({ colors: ['#333333', '#444444'] });
    expect(edited.config.recipe.background).toEqual(initial.config.recipe.background);

    const restored = apply(edited, { type: 'delete-variant', id: 'dark' }, { type: 'undo' });
    expect(restored.config.dark).toEqual(edited.config.dark);
    expect(restored.design).toBe('dark');
    const json = serializeRecipe(restored, 'wrapper');
    expect(JSON.parse(json)).not.toHaveProperty('assets');
    expect(Object.values(JSON.parse(json).variants.dark.layers)).toMatchObject([{ shape: { type: 'path' } }]);
    const saved = await Effect.runPromise(resolveRecipeFromMemory(json, new Map()));
    expect(saved.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      src: expect.stringContaining(ShapeSvgs.spark.trim()),
    });
  });

  it('updates the main layer for platform exports even while editing Dark', () => {
    const dark = apply(Initial, { type: 'add-variant', preset: 'dark' });
    const state = apply(dark, { type: 'set-foreground-layer', name: 'Accent' });
    expect(state.config.assets?.foregroundLayer).toBe('Accent');
    expect(state.config.dark).toEqual(dark.config.dark);
  });

  it('assigns the first dark and monochrome variants without replacing later choices', () => {
    const state = apply(
      Initial,
      { type: 'add-variant', preset: 'dark' },
      { type: 'add-variant', preset: 'monochrome' },
      { type: 'add-variant', preset: 'dark' },
      { type: 'add-variant', preset: 'monochrome' },
    );
    expect(state.config.targets?.ios?.dark).toBe('dark');
    expect(state.config.targets?.android?.monochrome).toBe('monochrome');
    expect(state.variantId).toBe('monochrome-2');
    const unassigned = apply(
      state,
      { type: 'update-target', target: 'android', patch: { monochrome: undefined } },
      { type: 'update-target', target: 'ios', patch: { dark: undefined } },
      { type: 'add-variant', preset: 'monochrome' },
      { type: 'add-variant', preset: 'dark' },
    );
    expect(unassigned.config.targets?.android?.monochrome).toBeUndefined();
    expect(unassigned.config.targets?.ios?.dark).toBeUndefined();
  });
});

describe('studioReducer layers', () => {
  it('adds a layer on top, selects it, and renames its file when the path holds other content', () => {
    const state = apply(Initial, {
      type: 'add-layer',
      name: 'Symbol',
      file: { path: 'symbol.svg', content: ShapeSvgs.circle },
    });

    expect(getLayerNames(state)).toEqual(['Symbol 2', 'Accent', 'Symbol']);
    expect(state.selected).toBe(0);
    expect(getLayers(state)[0]).toMatchObject({ src: 'symbol-2.svg' });
    expect(state.files.get('symbol-2.svg')).toBe(ShapeSvgs.circle);
    expect(state.files.get('symbol.svg')).toBe(Initial.files.get('symbol.svg'));
  });

  it('moves a layer and keeps it selected, ignoring moves past either end', () => {
    const moved = apply(Initial, { type: 'move-layer', index: 0, offset: 1 });

    expect(getLayerNames(moved)).toEqual(['Symbol', 'Accent']);
    expect(moved.selected).toBe(1);
    expect(apply(moved, { type: 'move-layer', index: 1, offset: 1 })).toBe(moved);
  });

  it('duplicates a layer under a unique name', () => {
    const state = apply(Initial, { type: 'duplicate-layer', index: 1 });

    expect(getLayerNames(state)).toEqual(['Accent', 'Symbol Copy', 'Symbol']);
  });

  it('deletes a layer along with the references that would fail validation', async () => {
    const withoutAccent = apply(
      Initial,
      { type: 'add-variant', preset: 'dark' },
      { type: 'toggle-layer-visibility', index: 0 },
      { type: 'delete-layer', index: 0 },
    );
    const withoutSymbol = apply(Initial, { type: 'delete-layer', index: 1 });

    expect(getLayerNames(withoutAccent)).toEqual(['Symbol']);
    expect(withoutAccent.config.variants?.dark?.design?.overrides?.layers).toEqual([[]]);
    expect(JSON.parse(serializeRecipe(withoutSymbol, 'wrapper'))).not.toHaveProperty('assets.foregroundLayer');
    await expect(checkRecipe(withoutAccent)).resolves.toMatchObject({ ok: true });
    await expect(checkRecipe(withoutSymbol)).resolves.toMatchObject({ ok: true });
  });

  it('renames references when a layer is renamed', () => {
    const state = apply(
      Initial,
      { type: 'add-variant', preset: 'dark' },
      { type: 'select-variant', id: 'default' },
      { type: 'update-layer', index: 0, patch: { name: 'Halo' } },
    );

    expect(state.config.variants?.dark?.design?.recipe.layers?.[0]?.name).toBe('Halo');
  });

  it('toggles visibility back and forth', () => {
    const hidden = apply(Initial, { type: 'toggle-layer-visibility', index: 1 });
    const shown = apply(hidden, { type: 'toggle-layer-visibility', index: 1 });

    expect(getLayers(hidden)[1]?.visible).toBe(false);
    expect(getLayers(shown)[1]?.visible).toBe(true);
  });
});

describe('studioReducer history', () => {
  const Toggle: StudioAction = { type: 'toggle-layer-visibility', index: 1 };

  it('undoes and redoes an edit, restoring the recipe and the selection', () => {
    const deleted = apply(Initial, { type: 'select-layer', index: 1 }, { type: 'delete-layer', index: 1 });
    const undone = apply(deleted, { type: 'undo' });
    const redone = apply(undone, { type: 'redo' });

    expect(getLayerNames(deleted)).toEqual(['Accent']);
    expect(getLayerNames(undone)).toEqual(['Accent', 'Symbol']);
    expect(undone.selected).toBe(1);
    expect(getLayerNames(redone)).toEqual(['Accent']);
    expect(canUndo(redone)).toBe(true);
    expect(canRedo(redone)).toBe(false);
  });

  it('leaves selection changes out of the history', () => {
    const state = apply(Initial, { type: 'select-layer', index: 0 }, { type: 'select-layer', index: 1 });

    expect(canUndo(state)).toBe(false);
    expect(apply(state, { type: 'undo' })).toBe(state);
  });

  it('drops the redo steps once a new edit is made', () => {
    const state = apply(Initial, Toggle, { type: 'undo' }, { type: 'rename', name: 'Fresh' });

    expect(canRedo(state)).toBe(false);
    expect(apply(state, { type: 'redo' })).toBe(state);
  });

  it('folds a continuous stream of the same edit into one step', () => {
    const typed = apply(
      Initial,
      { type: 'rename', name: 'A' },
      { type: 'rename', name: 'Ab' },
      { type: 'rename', name: 'Abc' },
    );
    const undone = apply(typed, { type: 'undo' });

    expect(typed.config.recipe.name).toBe('Abc');
    expect(undone.config.recipe.name).toBe(Initial.config.recipe.name);
    expect(canUndo(undone)).toBe(false);
  });

  it('keeps separate steps for the same edit around a different one', () => {
    const state = apply(Initial, { type: 'rename', name: 'A' }, Toggle, { type: 'rename', name: 'B' });

    expect(apply(state, { type: 'undo' }).config.recipe.name).toBe('A');
  });

  it('starts a new step for each committed slider drag on the same field', () => {
    const state = apply(Initial, ...dragOpacity(10, 20), ...dragOpacity(30, 40));
    const once = apply(state, { type: 'undo' });
    const twice = apply(once, { type: 'undo' });

    expect(getLayers(state)[0]?.opacity).toBe(40);
    expect(getLayers(once)[0]?.opacity).toBe(20);
    expect(getLayers(twice)[0]?.opacity).toBe(getLayers(Initial)[0]?.opacity);
    expect(canUndo(twice)).toBe(false);
  });

  it(`keeps at most ${MaxHistory} steps`, () => {
    // After 61 toggles the oldest step left is the 11th toggle's state, an odd count, so the layer is hidden.
    const state = apply(Initial, ...Array.from({ length: MaxHistory + 11 }, () => Toggle));
    const undone = apply(state, ...Array.from({ length: MaxHistory + 11 }, (): StudioAction => ({ type: 'undo' })));

    expect(state.past).toHaveLength(MaxHistory);
    expect(canUndo(undone)).toBe(false);
    expect(getLayers(undone)[1]?.visible).toBe(false);
  });
});

describe('studioReducer Liquid Glass', () => {
  it('merges glass updates into the existing spec', () => {
    const state = apply(Initial, { type: 'update-glass', index: 1, glass: { blur: { enabled: false, value: 25 } } });

    expect(getLayers(state)[1]).toMatchObject({
      liquidGlass: { specularIntensity: 60, blur: { enabled: false, value: 25 } },
    });
  });

  it('sets advanced effects and drops them all on reset', () => {
    const tuned = apply(
      Initial,
      { type: 'set-glass-effect', index: 0, key: 'bevel', value: 2.5 },
      { type: 'set-glass-effect', index: 0, key: 'frostiness', value: 40 },
    );
    const reset = apply(tuned, { type: 'reset-glass-effects', index: 0 });

    expect(getLayers(tuned)[0]).toMatchObject({ liquidGlass: { effects: { bevel: 2.5, frostiness: 40 } } });
    expect(JSON.parse(serializeRecipe(reset, 'wrapper'))).not.toHaveProperty('recipe.layers.0.liquidGlass.effects');
  });
});

describe('studioReducer targets', () => {
  it('round trips the build root independently of platform overrides and custom exports', async () => {
    const output = { manifest: true, exports: [{ file: 'mark.svg' }], targets: { web: 'public' } };
    const start = { ...Initial, config: { ...Initial.config, output } };
    const root = { type: 'set-output-path', target: 'root', path: ' ../client assets ' } as const;
    const edited = apply(start, root);
    const content = serializeRecipe(edited, 'wrapper');
    const reopened = apply(Initial, await buildImportAction([{ path: 'icon.json', content }]));
    expect(reopened.config.output).toEqual({ ...output, dir: '../client assets' });
    expect(apply(edited, root)).toBe(edited);
    expect(apply(edited, { type: 'undo' }).config.output).toEqual(output);
    expect(apply(reopened, { ...root, path: '' }).config.output).toEqual(output);
    expect(apply(Initial, root, { ...root, path: '.' }).config.output).toBeUndefined();
    expect(apply(Initial, { ...root, path: 'dist/icons' }).config.output).toEqual({ dir: 'dist/icons' });
  });

  it('saves each platform directory independently of variants, custom files and the output root', async () => {
    const output = { dir: 'dist', manifest: true, exports: [{ file: 'mark.svg' }] };
    const start = { ...Initial, config: { ...Initial.config, output } };
    const edited = apply(
      start,
      { type: 'set-output-path', target: 'web', path: '.' },
      { type: 'set-output-path', target: 'pwa', path: ' ./public/icons/ ' },
      { type: 'set-output-path', target: 'android', path: 'src/main/res' },
      { type: 'set-output-path', target: 'ios', path: 'app/Assets.xcassets' },
      { type: 'set-output-path', target: 'macos', path: 'desktop/mac' },
      { type: 'set-output-path', target: 'windows', path: 'desktop/win' },
      { type: 'update-target', target: 'web', patch: { padding: 12 } },
    );
    const saved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(edited, 'wrapper'), new Map()));
    expect(saved.config.output).toEqual({
      ...output,
      targets: {
        web: '.',
        pwa: 'public/icons',
        android: 'src/main/res',
        ios: 'app/Assets.xcassets',
        macos: 'desktop/mac',
        windows: 'desktop/win',
      },
    });
    const defaults = apply(
      edited,
      { type: 'set-output-path', target: 'pwa', path: 'web' },
      { type: 'set-output-path', target: 'ios', path: '' },
      { type: 'reset-target', target: 'web' },
    );
    expect(defaults.config.output?.targets).toEqual({
      android: 'src/main/res',
      macos: 'desktop/mac',
      windows: 'desktop/win',
    });
    expect(defaults.config.targets?.web).toBeUndefined();
    const undone = apply(defaults, { type: 'undo' });
    expect(undone.config.output?.targets?.web).toBe('.');
    expect(undone.config.targets?.web?.padding).toBe(12);
    expect(apply(undone, { type: 'reset-targets' }).config.output).toEqual(output);
  });

  it('rejects invalid output paths without replacing the previous directory or creating undo steps', () => {
    const valid = apply(Initial, { type: 'set-output-path', target: 'web', path: 'public' });
    for (const path of ['../public', 'src/../public', '/etc', 'C:/public', String.raw`src\public`, 'bad?name']) {
      expect(apply(valid, { type: 'set-output-path', target: 'web', path })).toBe(valid);
    }
    expect(apply(valid, { type: 'set-output-path', target: 'web', path: '' }).config.output).toBeUndefined();
  });

  it('previews the uploaded SVG colors for a transparent logo while keeping Studio edits on other targets', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="#123456"/></svg>';
    const state = apply(
      createStudioState(DefaultPreset),
      { type: 'add-layer', name: 'Logo', file: { path: 'logo.svg', content: svg } },
      { type: 'set-color', target: { design: 'default', layer: 0, slot: 'svg', index: 0 }, color: '#FFFFFF', svg },
      { type: 'add-variant', preset: 'transparent' },
      { type: 'set-color', target: { design: 'dark', layer: 0, slot: 'svg', index: 0 }, color: '#123456', svg },
      {
        type: 'update-target',
        target: 'web',
        patch: { variant: 'transparent' },
      },
    );
    const check = await checkRecipe(state);
    if (!check.ok) {
      throw new Error(check.message);
    }
    const web = deriveRenderVariant(check.resolved, { target: 'web', size: 1024 });
    const pwa = deriveRenderVariant(check.resolved, { target: 'pwa', size: 1024 });
    expect(web.enclosure).toBe('transparent');
    expect(web.recipe.layers?.[0]).toMatchObject({ src: expect.stringContaining('#123456') });
    expect(pwa.recipe.layers?.[0]).toMatchObject({ src: expect.stringContaining('#FFFFFF') });
  });

  it('keeps named exports independent of target resets and other output settings', async () => {
    const start = { ...Initial, config: { ...Initial.config, output: { dir: 'artwork', manifest: true } } };
    const logo = { variant: 'transparent' } as const;
    const state = apply(
      start,
      { type: 'add-variant', preset: 'transparent' },
      { type: 'update-target', target: 'web', patch: logo },
      { type: 'add-export' },
      { type: 'update-export', index: 0, patch: logo },
      { type: 'add-export' },
      { type: 'update-export', index: 1, patch: { file: 'branding/icon.png', size: 256 } },
    );
    const saved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(state, 'wrapper'), new Map()));
    expect(saved.config.targets?.web).toMatchObject(logo);
    expect(saved.config.output?.exports).toEqual([
      { file: 'icon.svg', ...logo },
      { file: 'branding/icon.png', size: 256 },
    ]);
    const reset = apply(state, { type: 'reset-targets' }, { type: 'remove-export', index: 0 });
    expect(reset.config.output?.exports).toEqual([{ file: 'branding/icon.png', size: 256 }]);
    expect(apply(reset, { type: 'undo' }).config.output).toEqual(state.config.output);
    expect(apply(reset, { type: 'remove-export', index: 0 }).config.output).toEqual(start.config.output);
  });

  it('edits and resets Web and PWA independently', () => {
    const off = apply(
      Initial,
      { type: 'update-target', target: 'web', patch: { enabled: false, padding: 10 } },
      { type: 'update-target', target: 'pwa', patch: { enabled: false, padding: 5 } },
    );
    for (const target of ['web', 'pwa'] as const) {
      const enabled = apply(off, { type: 'update-target', target, patch: { enabled: true } });
      expect(isTargetEnabled(enabled.config, target)).toBe(true);
      expect(isTargetEnabled(enabled.config, target === 'web' ? 'pwa' : 'web')).toBe(false);
      expect(enabled.config.targets?.web?.padding).toBe(10);
      expect(enabled.config.targets?.pwa?.padding).toBe(5);
      const reset = apply(enabled, { type: 'reset-target', target });
      expect(reset.config.targets?.[target]).toBeUndefined();
      expect(isTargetEnabled(reset.config, target === 'web' ? 'pwa' : 'web')).toBe(false);
      expect(apply(enabled, { type: 'undo' }).config).toEqual(off.config);
    }
  });
  it('restores all platform overrides with one undo after Reset All', () => {
    const changed = apply(
      Initial,
      { type: 'update-target', target: 'web', patch: { enabled: false } },
      { type: 'update-target', target: 'pwa', patch: { padding: 12 } },
    );
    const reset = apply(changed, { type: 'reset-targets' });
    expect(reset.config.targets).toBeUndefined();
    expect(apply(reset, { type: 'undo' }).config).toEqual(changed.config);
  });

  it('patches an override and keeps its other fields', () => {
    const state = apply(
      Initial,
      { type: 'update-target', target: 'android', patch: { foregroundScale: 0.9 } },
      { type: 'update-target', target: 'android', patch: { enabled: false } },
    );

    expect(state.config.targets?.android).toEqual({
      enabled: false,
      foregroundScale: 0.9,
    });
  });

  it('removes an override on reset', async () => {
    const state = apply(Initial, { type: 'reset-target', target: 'windows' });

    expect(JSON.parse(serializeRecipe(state, 'wrapper')).targets.windows).toEqual({});
    const check = await checkRecipe(state);
    expect(check.ok && check.report.targets.find((summary) => summary.target === 'windows')).toMatchObject({
      enclosure: 'squircle',
    });
  });
});

describe('studioReducer import', () => {
  it('adds subsequent images and replaces only the chosen layer while keeping its layout', async () => {
    const first = await buildImportAction([{ path: 'brand.svg', content: ShapeSvgs.circle }]);
    const second = await buildImportAction([{ path: 'accent.svg', content: ShapeSvgs.spark }]);
    const state = apply(createStudioState(DefaultPreset), first, second);
    expect(getLayerNames(state)).toEqual(['Accent', 'Brand']);
    expect(state.config.assets?.foregroundLayer).toBe('Brand');
    for (const layer of getLayers(state)) {
      expect(layer).toMatchObject({ layout: { scale: 72 }, liquidGlass: { enabled: false } });
    }
    const edited = apply(state, {
      type: 'replace-image',
      index: 1,
      file: { path: 'brand.svg', content: ShapeSvgs.spark },
    });
    expect(getLayers(edited)[0]).toEqual(getLayers(state)[0]);
    expect(getLayers(edited)[1]).toMatchObject({ name: 'Brand', src: ShapeSvgs.spark, layout: { scale: 72 } });
    expect(apply(edited, { type: 'undo' }).config).toEqual(state.config);
  });

  const Minimal = Presets.find((preset) => preset.id === 'minimal');

  it('replaces the recipe and merges its files over the current ones', () => {
    const state = apply(Initial, {
      type: 'import',
      recipe: { config: Minimal?.config ?? Initial.config, format: 'native' },
      files: [{ path: 'symbol.svg', content: ShapeSvgs.spark }],
    });

    expect(state.config).toMatchObject({ ...Minimal?.config, androidThemed: 'off' });
    expect(state.format).toBe('native');
    expect(state.presetId).toBeNull();
    expect(state.files.get('symbol.svg')).toBe(ShapeSvgs.spark);
    expect(state.files.get('accent.svg')).toBe(Initial.files.get('accent.svg'));
  });

  it('adds images as layers in drop order when no recipe comes with them', () => {
    const state = apply(Initial, {
      type: 'import',
      recipe: null,
      files: [
        { path: 'app-logo.png', content: PngBytes },
        { path: 'badge_mark.svg', content: ShapeSvgs.circle },
      ],
    });

    expect(getLayerNames(state)).toEqual(['App logo', 'Badge mark', 'Accent', 'Symbol']);
    expect(state.selected).toBe(0);
  });
});

describe('serializeRecipe', () => {
  it('writes a portable document that resolves with no companion files', async () => {
    const withRaster = apply(Initial, {
      type: 'add-layer',
      name: 'Photo',
      file: { path: 'photo.png', content: PngBytes },
    });
    const document: unknown = JSON.parse(serializeRecipe(withRaster, 'wrapper'));

    expect(document).toMatchObject({
      $version: 1,
      layers: [{ asset: 'photo' }, { asset: 'accent' }, { asset: 'symbol', id: 'layer-2' }],
      foreground: 'layer-2',
      assets: { photo: { src: `data:image/png;base64,${btoa(String.fromCodePoint(...PngBytes))}` } },
    });
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(Initial, 'wrapper'), new Map()));
    expect(resolved.config.recipe.name).toBe('Glass Layers');
  });

  it('writes only the native recipe, without wrapper-only fields', () => {
    const document: unknown = JSON.parse(serializeRecipe(Initial, 'native'));

    expect(document).toMatchObject({ name: 'Glass Layers', layers: [{ name: 'Accent' }, { name: 'Symbol' }] });
    expect(document).not.toHaveProperty('schemaVersion');
    expect(document).not.toHaveProperty('assets');
    expect(document).not.toHaveProperty('targets');
  });

  it('inlines normalized ./ paths and prefers project-root icon.json over other JSON files in dropped folders', async () => {
    const action = await buildImportAction([
      { path: 'my-icon/art/metadata.json', content: '{"not":"a recipe"}' },
      {
        path: 'my-icon/icon.json',
        content: JSON.stringify({ name: 'Nested', layers: [{ name: 'Glyph', src: './art/glyph.svg' }] }),
      },
      { path: 'my-icon/art/glyph.svg', content: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"/>' },
    ]);
    const imported = apply(Initial, action);
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(imported, 'wrapper'), new Map()));

    expect(resolved.config.recipe.name).toBe('Nested');
    expect(imported.files.has('art/glyph.svg')).toBe(true);
  });

  it('preserves the first matching whitespace-variant override on rename, and cleans up trimmed group children on delete', () => {
    const withOverrides: StudioState = {
      ...Initial,
      config: {
        schemaVersion: 1,
        recipe: { name: 'Rename', layers: [{ name: 'Star', src: 'symbol.svg' }] },
        targets: { ios: { layerOverrides: { Star: { opacity: 33 }, ' Star ': { opacity: 77 } } } },
      },
    };
    const renamed = apply(withOverrides, { type: 'update-layer', index: 0, patch: { name: 'Badge' } });
    expect(renamed.config.targets?.ios?.layerOverrides).toEqual({ Badge: { opacity: 33 } });

    const withGroup: StudioState = {
      ...Initial,
      config: {
        schemaVersion: 1,
        recipe: {
          name: 'Grouped',
          layers: [{ type: 'group', name: 'Badges', layers: [{ name: ' Star ', src: 'symbol.svg' }] }],
        },
        assets: { foregroundLayer: 'Star' },
        targets: { ios: { layerOverrides: { Star: { opacity: 50 }, Badges: { visible: true } } } },
      },
    };
    const duplicated = apply(withGroup, { type: 'duplicate-layer', index: 0 });
    const layers = getLayers(duplicated);
    expect(layers[0]?.name).toBe('Badges Copy');
    expect(layers[0]?.type === 'group' ? layers[0].layers?.[0]?.name : undefined).toBe('Star Copy');

    const deleted = apply(withGroup, { type: 'delete-layer', index: 0 });
    expect(deleted.config.assets?.foregroundLayer).toBeUndefined();
    expect(deleted.config.targets?.ios?.layerOverrides).toEqual({});
  });
});
