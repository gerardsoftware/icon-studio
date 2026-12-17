import { encodeBase64, encodePng, exportAppleIconBundle, resolveRecipeFromMemory } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';

import { DefaultPreset, getPreset } from '#presets/presets';
import { buildImportAction } from '#studio/import';
import { planRecipeExport, recipeZip } from '#studio/recipe-export';
import { createStudioState, exportRecipeDocument, serializeRecipe, studioReducer } from '#studio/state';

const glass = getPreset('glass-layers');
if (!glass) {
  throw new Error('Missing Glass Layers');
}
const blank = createStudioState(DefaultPreset);
const base = createStudioState(glass);

describe('Studio files', () => {
  it('downloads the displayed linked JSON with shared and Dark assets, then opens the ZIP as a project', async () => {
    const png = encodePng(Uint8Array.of(25, 128, 58, 255), 1, 1);
    const logo =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle id="dot" cx="16" cy="16" r="8"/></svg>';
    const content = JSON.stringify({
      $version: 1,
      $schema: './icon.schema.json',
      name: 'Test',
      assets: {
        mark: { svg: logo },
        night: { src: 'data:image/png;base64,' + encodeBase64(png) },
        unused: { svg: logo.replace('dot', 'unused') },
      },
      variants: { dark: { name: 'Dark', layers: { mark: { asset: 'night' } } } },
      layers: [
        { type: 'vector', asset: 'mark', element: 'dot', name: 'Dot' },
        { type: 'image', asset: 'mark', name: 'Mark', id: 'mark' },
      ],
    });
    const state = studioReducer(blank, await buildImportAction([{ path: 'icon.json', content }]));
    const document = exportRecipeDocument(state, 'wrapper');
    const portable = serializeRecipe(state, 'wrapper');
    const linked = planRecipeExport(document, 'linked');
    const archive = await recipeZip(linked);
    const files = unzipSync(archive);
    expect(Object.keys(files).sort()).toEqual(['assets/mark.svg', 'assets/night.png', 'icon.json', 'icon.schema.json']);
    expect(new TextDecoder().decode(files['icon.json'])).toEqual(linked.text);
    expect(JSON.parse(linked.text)).toMatchObject({
      $schema: './icon.schema.json',
      assets: { mark: { src: 'assets/mark.svg' }, night: { src: 'assets/night.png' } },
    });
    expect(new TextDecoder().decode(files['assets/mark.svg'])).toBe(logo);
    expect(files['assets/night.png']).toEqual(png);
    expect(planRecipeExport(document, 'embedded').text).toBe(portable);
    const opened = studioReducer(blank, await buildImportAction([{ path: 'test-recipe.zip', content: archive }]));
    expect(exportRecipeDocument(opened, 'wrapper')).toEqual(document);
  });

  it('allocates portable filenames without renaming recipe keys', () => {
    const output = planRecipeExport(
      {
        $version: 1,
        assets: { Logo: { svg: '<svg/>' }, logo: { svg: '<svg/>' }, CON: { svg: '<svg/>' } },
        layers: [],
      },
      'linked',
    );
    expect(JSON.parse(output.text).assets).toEqual({
      Logo: { src: 'assets/Logo.svg' },
      logo: { src: 'assets/logo-2.svg' },
      CON: { src: 'assets/_CON.svg' },
    });
  });

  it('keeps a recipe with no image files self-contained even when Linked was selected', () => {
    const document = exportRecipeDocument(blank, 'wrapper');
    const output = planRecipeExport(document, 'linked');
    expect(output.files.size).toBe(0);
    expect(output.text).toBe(serializeRecipe(blank, 'wrapper'));
    expect(output.reason).toContain('No image files');
  });

  it('saves a self-contained recipe and lets Undo recover the open project after New', async () => {
    const saved = serializeRecipe(base, 'wrapper');
    const opened = studioReducer(blank, await buildImportAction([{ path: 'icon.json', content: saved }]));
    expect(opened.config.recipe.layers?.[0]).toMatchObject({ src: glass.files['accent.svg'] });
    const next = studioReducer(opened, { type: 'load-preset', preset: DefaultPreset });
    expect(next.config).toEqual(blank.config);
    expect(studioReducer(next, { type: 'undo' }).config).toEqual(opened.config);
  });

  it('opens Studio’s Apple ZIP with its original layer order, glass and separate Dark layout', async () => {
    const dark = studioReducer(base, { type: 'add-variant', preset: 'dark' });
    const edited = studioReducer(dark, { type: 'update-layout', index: 0, layout: { scale: 64, x: 12.5 } });
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(edited, 'wrapper'), new Map()));
    const bundle = exportAppleIconBundle(resolved, 'ios');
    const content = zipSync(
      Object.fromEntries(Object.entries(bundle.files).map(([path, data]) => [`${bundle.name}/${path}`, data])),
    );
    const action = await buildImportAction([{ path: 'AppIcon.icon.zip', content }], true);
    const opened = studioReducer(blank, action);
    expect(opened.config.recipe.background).toEqual(base.config.recipe.background);
    expect(opened.config.recipe.layers).toMatchObject([
      { name: 'Accent', opacity: 90, liquidGlass: { enabled: true, blur: { enabled: true, value: 40 } } },
      { name: 'Symbol' },
    ]);
    expect(opened.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      visible: true,
      layout: { scale: 64, x: 12.5 },
    });
    const saved = await Effect.runPromise(resolveRecipeFromMemory(serializeRecipe(opened, 'wrapper'), new Map()));
    expect(saved.config.recipe.layers?.[0]).toMatchObject({ src: glass.files['accent.svg'] });
  });

  it('reads a loose .icon folder and transforms its small SVGs into Studio coordinates', async () => {
    const image = { 'image-name': 'Mark.svg', position: { scale: 4, 'translation-in-points': [32, 0] } };
    const group = { name: 'Mark', layers: [image, image], position: { scale: 2, 'translation-in-points': [64, -128] } };
    const opened = studioReducer(
      blank,
      await buildImportAction(
        [
          { path: 'Weather.icon/icon.json', content: JSON.stringify({ groups: [group] }) },
          {
            path: 'Weather.icon/Assets/Mark.svg',
            content:
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="16"/></svg>',
          },
        ],
        true,
      ),
    );
    expect(opened.config.recipe.name).toBe('Weather');
    expect(opened.config.layerGroups).toEqual([{ name: 'Mark', start: 0, count: 2 }]);
    expect(opened.config.recipe.layers?.[0]).toMatchObject({ layout: { scale: 50, x: 12.5, y: -12.5 } });
  });

  it('rejects missing artwork and malformed archives before changing projects', async () => {
    const content = JSON.stringify({ groups: [{ layers: [{ 'image-name': 'Lost.svg' }] }] });
    await expect(buildImportAction([{ path: 'App.icon/icon.json', content }], true)).rejects.toThrow(
      'Missing Assets/Lost.svg',
    );
    await expect(buildImportAction([{ path: 'icon.json', content: JSON.stringify(base.config) }])).rejects.toThrow(
      'Import Folder',
    );
    await expect(buildImportAction([{ path: 'App.icon.zip', content: new Uint8Array(3) }], true)).rejects.toThrow(
      'valid ZIP',
    );
  });
});
