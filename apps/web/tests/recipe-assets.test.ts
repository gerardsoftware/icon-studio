import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';

import { DefaultPreset } from '#presets/presets';
import { studioAssets, renameAsset, usageCount } from '#studio/assets';
import { deconstruct } from '#studio/optimize';
import { replaceAsset } from '#studio/replace-asset';
import { assetStatus, declareAsset } from '#studio/declare-asset';
import type { AssetSelection } from '#studio/declare-asset';
import { buildImportAction } from '#studio/import';
import { planRecipeExport, recipeZip } from '#studio/recipe-export';
import { createStudioState, exportRecipeDocument, getRecipeText, studioReducer } from '#studio/state';
import type { StudioState } from '#studio/state';

const blank = createStudioState(DefaultPreset);
const sun = {
  type: 'ellipse',
  name: 'Sun',
  id: 'sun',
  width: 240,
  height: 240,
  center: [720, 310],
  styles: { 0: '$Brand' },
  scale: 80,
  x: 5,
  effects: { glass: { enabled: true, blur: 30 } },
};
const peak = { id: 'peak', type: 'path', name: 'Peak', d: 'M120 780 L480 240 L860 780 Z' };
const project = {
  $version: 1,
  name: 'Orbit',
  variables: { Brand: '#E89B42' },
  variants: {
    dark: { name: 'Dark', layers: { sun: { styles: { 0: '#FFCC00' }, opacity: 60 } } },
    mono: { name: 'Mono', type: 'monochrome', layers: { sun: { visible: false } } },
  },
  layers: [{ type: 'group', name: 'Mark', sharedGlass: true, layers: [sun, peak] }],
};
const group = { start: 0, count: 2, name: 'Mark', group: true };

async function open(doc: unknown) {
  return studioReducer(blank, await buildImportAction([{ path: 'icon.json', content: JSON.stringify(doc) }]));
}

function promote(state: StudioState, selection: AssetSelection) {
  const config = declareAsset(state, selection);
  if (!config) {
    throw new Error('Expected editable artwork');
  }
  return studioReducer(state, { type: 'declare-asset', config });
}

describe('Recipe assets', () => {
  it('slugs asset names without breaking shared references, variant overrides or linked filenames', async () => {
    const base = await open({
      $version: 1,
      assets: { Brand_Mark: gradient(24), second: gradient(64) },
      layers: [
        { id: 'mark', type: 'image', asset: 'Brand_Mark' },
        { type: 'image', asset: 'second' },
      ],
      variants: { dark: { name: 'Dark', layers: { mark: { asset: 'second' } } } },
    });
    const asset = [...studioAssets(base.config).values()].find((item) => item.name === 'second');
    if (!asset) {
      throw new Error('Missing second asset');
    }
    const renamed = studioReducer(base, {
      type: 'edit-assets',
      before: base.config,
      changes: { config: renameAsset(base.config, asset, 'Brand / Mark!') },
    });
    const doc = exportRecipeDocument(renamed, 'wrapper');
    expect(doc.layers).toMatchObject([{ asset: 'brand-mark' }, { asset: 'brand-mark-2' }]);
    expect(doc.variants?.dark?.layers?.mark).toMatchObject({ asset: 'brand-mark-2' });
    expect([...planRecipeExport(doc, 'linked').files.keys()]).toEqual([
      'assets/brand-mark.svg',
      'assets/brand-mark-2.svg',
    ]);
    expect(exportRecipeDocument(await open(doc), 'wrapper')).toEqual(doc);
    expect(studioReducer(renamed, { type: 'undo' }).config).toBe(base.config);
  });

  it('moves a shape into one named source without changing the canvas or its overrides', async () => {
    const original = await open(project);
    const next = promote(original, { start: 0, count: 1, name: 'Sun', group: false });
    expect(getRecipeText(next)).toBe(getRecipeText(original));
    const doc = exportRecipeDocument(next, 'wrapper');
    expect(doc).toMatchObject({
      variants: project.variants,
      assets: { sun: { svg: expect.stringContaining('<ellipse') } },
      layers: [
        {
          name: 'Mark',
          sharedGlass: true,
          layers: [
            {
              type: 'image',
              asset: 'sun',
              scale: 80,
              x: 5,
              styles: { 0: '$Brand' },
              effects: { glass: { enabled: true, blur: 30 } },
            },
            peak,
          ],
        },
      ],
    });
    expect(exportRecipeDocument(await open(doc), 'wrapper')).toEqual(doc);
    expect(studioReducer(next, { type: 'undo' }).config).toEqual(original.config);
  });

  it('uses a single editable SVG across nested folders, relinks the ZIP and retains existing style bindings', async () => {
    const initial = await open({
      ...project,
      layers: [
        { type: 'group', name: 'Artwork', layers: [...project.layers, { type: 'rectangle', width: 540, height: 84 }] },
      ],
    });
    const promoted = promote(initial, { ...group, count: 3, name: 'Artwork' });
    const doc = exportRecipeDocument(promoted, 'wrapper');
    const output = planRecipeExport(doc, 'linked', true);
    expect([...output.files.keys()]).toEqual(['assets/artwork.svg']);
    const bytes = await recipeZip(output);
    const archive = unzipSync(bytes);
    const svg = new TextDecoder().decode(archive['assets/artwork.svg']);
    expect(svg).toContain('<ellipse id="part-1"');
    expect(svg).toContain('<path id="part-2"');
    expect(svg).toContain('<rect id="part-3"');
    const reopened = studioReducer(blank, await buildImportAction([{ path: 'project.zip', content: bytes }]));
    expect(exportRecipeDocument(reopened, 'wrapper')).toEqual({ ...doc, $schema: './icon.schema.json' });
    expect(reopened.config.recipe.layers?.[0]).toMatchObject({ src: expect.stringContaining('#E89B42') });
    expect(reopened.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      src: expect.stringContaining('#FFCC00'),
    });
    expect(reopened.config.layerGroups).toHaveLength(2);
  });

  it('preserves independent frames and namespaces duplicate gradient IDs inside a composite asset', async () => {
    const initial = await open({
      $version: 1,
      assets: { one: gradient(24), two: gradient(64) },
      layers: [
        {
          type: 'group',
          name: 'Mark',
          composite: true,
          layers: [
            { type: 'image', asset: 'one' },
            { type: 'image', asset: 'two' },
          ],
        },
      ],
    });
    const next = promote(initial, { ...group, count: 1 });
    const doc = exportRecipeDocument(next, 'wrapper');
    expect(Object.keys(doc.assets ?? {})).toEqual(['mark']);
    const opened = await open(doc);
    expect(opened.config.recipe.layers?.[0]).toMatchObject({
      type: 'group',
      layers: [
        { src: expect.stringContaining('viewBox="0 0 24 32"') },
        { src: expect.stringContaining('viewBox="0 0 64 32"') },
      ],
    });
    expect(JSON.stringify(doc.assets)).toContain('url(#part-1-sun)');
    expect(JSON.stringify(doc.assets)).toContain('url(#part-2-sun)');
    expect(exportRecipeDocument(opened, 'wrapper')).toEqual(doc);
  });

  it('keeps mixed raster groups intact and allows declaring only the vector child', async () => {
    const initial = await open({
      $version: 1,
      assets: {
        pixel: {
          src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
        },
      },
      layers: [{ type: 'group', name: 'Mark', layers: [peak, { type: 'image', asset: 'pixel' }] }],
    });
    expect(assetStatus(initial, group)).toBe('SVG only');
    const next = promote(initial, { start: 0, count: 1, name: 'Peak', group: false });
    expect(Object.keys(exportRecipeDocument(next, 'wrapper').assets ?? {})).toEqual(['peak', 'pixel']);
  });

  it('bundles the local schema on request and preserves custom references without fetching them', async () => {
    const doc = exportRecipeDocument(blank, 'wrapper');
    const result = planRecipeExport(doc, 'embedded', true);
    expect(result.zip).toBe(true);
    const files = unzipSync(await recipeZip(result));
    expect(new TextDecoder().decode(files['icon.json'])).toBe(result.text);
    expect(JSON.parse(new TextDecoder().decode(files['icon.schema.json']))).toHaveProperty('$schema');
    expect(JSON.parse(result.text).$schema).toBe('./icon.schema.json');
    const custom = { ...doc, $schema: 'https://example.org/schema.json' };
    expect(planRecipeExport(custom, 'embedded')).toMatchObject({ zip: false, schema: custom.$schema });
    expect(planRecipeExport(custom, 'embedded', false).text).toBe(planRecipeExport(doc, 'embedded').text);
    expect(doc.$schema).toBeUndefined();
  });
});

const gradient = (width: number) => ({
  svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 32"><defs><linearGradient id="sun"><stop stop-color="#ff0"/></linearGradient></defs><path d="M0 0H4V4Z" fill="url(#sun)"/></svg>`,
});

function onlyAsset(state: StudioState) {
  const assets = studioAssets(state.config);
  expect(assets.size).toBe(1);
  const [asset] = assets.values();
  if (!asset) {
    throw new Error('Expected an asset');
  }
  return asset;
}

describe('Studio assets', () => {
  it('keeps a separate Dark source intact when detaching a linked layer', async () => {
    const original = await open({
      $version: 1,
      variants: { dark: { name: 'Dark', layers: { peak: { asset: 'night' } } } },
      assets: { night: { svg: '<svg viewBox="0 0 32 32"><circle cx="8" cy="8" r="6"/></svg>' } },
      layers: [peak],
    });
    const state = promote(original, { start: 0, count: 1, name: 'Peak', group: false });
    const asset = Array.from(studioAssets(state.config).values()).find((item) => item.name === 'peak');
    if (!asset) {
      throw new Error('Expected an asset');
    }
    const detached = studioReducer(state, {
      type: 'edit-assets',
      before: state.config,
      changes: deconstruct(state, asset),
    });
    expect(onlyAsset(detached).name).toBe('night');
    expect(exportRecipeDocument(detached, 'wrapper')).toMatchObject({
      layers: [{ type: 'path' }],
      variants: { dark: { layers: { peak: { asset: 'night' } } } },
    });
  });

  it('detaches one group or all instances, preserving variants, bindings, effects and one-step undo', async () => {
    const declared = promote(await open(project), group);
    const state = studioReducer(declared, { type: 'insert-asset', asset: onlyAsset(declared) });
    const asset = onlyAsset(state);
    expect(usageCount(asset)).toBe(2);
    expect(studioReducer(state, { type: 'delete-asset', asset })).toBe(state);
    const one = studioReducer(state, {
      type: 'edit-assets',
      before: state.config,
      changes: deconstruct(state, asset, asset.instances[0]),
    });
    expect(usageCount(onlyAsset(one))).toBe(1);
    expect(exportRecipeDocument(one, 'wrapper').layers).toMatchObject([
      {
        type: 'group',
        layers: [
          {
            type: 'ellipse',
            styles: { 0: '$Brand' },
            effects: { glass: { enabled: true } },
            scale: 80,
            x: 5,
          },
          { type: 'path' },
        ],
      },
      {
        type: 'group',
        layers: [
          { type: 'vector', asset: 'mark' },
          { type: 'vector', asset: 'mark' },
        ],
      },
    ]);
    expect(studioReducer(one, { type: 'undo' }).config).toBe(state.config);
    const all = studioReducer(state, { type: 'edit-assets', before: state.config, changes: deconstruct(state, asset) });
    expect(studioAssets(all.config).size).toBe(0);
    expect(exportRecipeDocument(all, 'wrapper').assets).toBeUndefined();
    expect(studioReducer(all, { type: 'undo' }).config).toBe(state.config);
    await open(exportRecipeDocument(all, 'wrapper'));
  });

  it('keeps an unused SVG reusable as a group and allows deleting it', async () => {
    const state = promote(await open(project), group);
    const mark = onlyAsset(state);
    const detached = studioReducer(state, {
      type: 'edit-assets',
      before: state.config,
      changes: deconstruct(state, mark, group),
    });
    const unused = onlyAsset(detached);
    expect(usageCount(unused)).toBe(0);
    expect(exportRecipeDocument(detached, 'wrapper').assets).toBeUndefined();
    const inserted = studioReducer(detached, { type: 'insert-asset', asset: unused });
    expect(onlyAsset(inserted).instances).toEqual([{ start: 0, count: 2 }]);
    expect(exportRecipeDocument(inserted, 'wrapper').layers[0]).toMatchObject({
      type: 'group',
      layers: [
        { asset: 'mark', element: 'part-1' },
        { asset: 'mark', element: 'part-2' },
      ],
    });
    await open(exportRecipeDocument(inserted, 'wrapper'));
    const removed = studioReducer(detached, { type: 'delete-asset', asset: unused });
    expect(studioAssets(removed.config).size).toBe(0);
  });

  it('renames and replaces every shared source, rejecting missing SVG elements', async () => {
    const declared = promote(await open(project), group);
    const original = onlyAsset(declared);
    const changed = await replaceAsset(declared, original, {
      path: 'updated.svg',
      content: original.source.replace('M120', 'M155'),
    });
    expect(JSON.stringify(changed.config.variants?.dark?.design?.recipe.layers)).not.toContain('M120');
    expect(JSON.stringify(changed.config.variants?.dark?.design?.recipe.layers)).toContain('M155');
    const state = studioReducer(declared, { type: 'insert-asset', asset: onlyAsset(declared) });
    const renamed = studioReducer(state, {
      type: 'edit-assets',
      before: state.config,
      changes: { config: renameAsset(state.config, onlyAsset(state), 'brand') },
    });
    const asset = onlyAsset(renamed);
    expect(Object.keys(exportRecipeDocument(renamed, 'wrapper').assets ?? {})).toEqual(['brand']);
    const content = asset.source.replace('M120', 'M155');
    expect(content).not.toBe(asset.source);
    const changes = await replaceAsset(renamed, asset, { path: 'brand.svg', content });
    const replaced = studioReducer(renamed, { type: 'edit-assets', before: renamed.config, changes });
    expect(onlyAsset(replaced).source).toBe(content);
    expect(JSON.stringify(replaced.config.recipe.layers).match(/M155/g)?.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(replaced.config.variants?.dark?.design?.recipe.layers)).not.toContain('M120');
    expect(studioReducer(replaced, { type: 'undo' }).config).toBe(renamed.config);
    await expect(
      replaceAsset(renamed, asset, { path: 'invalid.svg', content: content.replace('part-2', 'missing') }),
    ).rejects.toThrow(/part-2/);
  });
});

function detach(state: StudioState, one = false) {
  const asset = onlyAsset(state);
  return studioReducer(state, {
    type: 'edit-assets',
    before: state.config,
    changes: deconstruct(state, asset, one ? asset.instances[0] : undefined),
  });
}

function openSvg(src: string) {
  return open({ $version: 1, layers: [{ type: 'image', src, name: 'Logo' }] });
}

describe('Deconstruct multi-shape SVGs', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <rect id="Base" width="60" height="60" x="2" y="2" rx="12" fill="#1166cc"/>
    <g id="Mark" transform="translate(2 3)" fill="#ffffff">
      <path id="Stroke" d="M10 40L30 10L50 40Z"/>
      <circle id="Dot" cx="30" cy="48" r="4" fill="#ffffff"/>
    </g>
  </svg>`;
  const recipe = {
    $version: 1,
    name: 'Three Shapes',
    assets: { logo: { svg } },
    variables: { Tint: '#FF9900' },
    variants: {
      dark: { name: 'Dark', layers: { logo: { styles: { 2: '#00FF00' }, scale: 78 } } },
      mono: { name: 'Mono', type: 'monochrome', layers: { logo: { visible: false } } },
      simple: { name: 'Simple', layers: { logo: { visible: false } } },
    },
    layers: [
      {
        type: 'image',
        name: 'Logo',
        id: 'logo',
        asset: 'logo',
        scale: 72,
        x: 14,
        styles: { 1: '$Tint' },
        effects: { glass: { enabled: true, blur: 35 } },
      },
      { ...peak, styles: { 0: '$Tint' } },
    ],
    targets: { web: { variant: 'simple' } },
  };
  it('splits the whole source in draw order with editable nested groups and independent paint', async () => {
    const original = await open(recipe);
    const state = detach(original);
    expect(state.range).toMatchObject({ start: 0, count: 3 });
    expect(studioAssets(state.config).size).toBe(0);
    const doc = exportRecipeDocument(state, 'wrapper');
    expect(doc.assets).toBeUndefined();
    expect(doc.layers).toMatchObject([
      {
        type: 'group',
        name: 'Logo',
        sharedGlass: true,
        layers: [
          {
            type: 'group',
            name: 'Mark',
            layers: [
              {
                type: 'ellipse',
                name: 'Dot',
                center: [30, 48],
                transform: 'translate(2 3)',
                scale: 72,
                x: 14,
              },
              {
                type: 'path',
                name: 'Stroke',
                styles: { 0: '$Tint' },
                effects: { glass: { blur: 35 } },
              },
            ],
          },
          { type: 'rectangle', name: 'Base', radius: 12, viewBox: [0, 0, 64, 64] },
        ],
      },
      { name: 'Peak', styles: { 0: '$Tint' } },
    ]);
    expect(Object.values(doc.variants?.dark?.layers ?? {})).toMatchObject([
      { styles: { 0: '#00FF00' }, scale: 78 },
      { scale: 78 },
      { scale: 78 },
    ]);
    expect(Object.values(doc.variants?.mono?.layers ?? {})).toEqual(
      Array.from({ length: 3 }, () => ({ visible: false })),
    );
    expect(Object.values(doc.variants?.simple?.layers ?? {})).toEqual(
      Array.from({ length: 3 }, () => ({ visible: false })),
    );
    expect(exportRecipeDocument(await open(doc), 'wrapper')).toEqual(doc);
    const edited = studioReducer(state, { type: 'update-variable', index: 0, color: '#ABCDEF' });
    expect(edited.config.recipe.layers?.[1]).toMatchObject({ src: expect.stringContaining('#ABCDEF') });
    expect(edited.config.recipe.layers?.[0]).toMatchObject({ src: expect.stringContaining('#ffffff') });
    const undo = studioReducer(state, { type: 'undo' });
    expect(undo.config).toBe(original.config);
    expect(exportRecipeDocument(studioReducer(undo, { type: 'redo' }), 'wrapper')).toEqual(doc);
  });
  it('expands a linked file for one instance or all copies, keeping surrounding layers in place', async () => {
    const config = {
      $version: 1,
      layers: [
        { type: 'image', src: 'badge.svg', name: 'Badge' },
        peak,
        { type: 'image', src: 'badge.svg', name: 'Badge Copy', x: 35 },
      ],
    };
    const state = studioReducer(
      blank,
      await buildImportAction([
        { path: 'icon.json', content: JSON.stringify(config) },
        { path: 'badge.svg', content: svg },
      ]),
    );
    const one = detach(state, true);
    expect(onlyAsset(one).instances).toEqual([{ start: 4, count: 1 }]);
    const all = detach(state);
    expect(studioAssets(all.config).size).toBe(0);
    expect(all.config.recipe.layers).toHaveLength(7);
    expect(all.config.recipe.layers?.[3]?.name).toBe('Peak');
    expect(all.config.recipe.layers?.[6]).toMatchObject({ layout: { x: 35 } });
    const doc = exportRecipeDocument(all, 'wrapper');
    expect(exportRecipeDocument(await open(doc), 'wrapper')).toEqual(doc);
  });
  it('creates two editable paths for a currentColor SVG with a compound lower path', async () => {
    const lower = 'M2 12L12 16L22 12ZM2 16L12 20L22 16Z';
    const source = `<svg width="24" height="24" fill="none" stroke-width="1.5" class="stack" viewBox="0 0 24 24">
      <path fill="currentColor" d="M2 8L12 4L22 8Z"/>
      <path fill="currentColor" fill-rule="evenodd" d="${lower}" clip-rule="evenodd"/>
    </svg>`;
    const state = detach(await openSvg(source));
    const doc = exportRecipeDocument(state, 'wrapper');
    expect(doc.assets).toBeUndefined();
    expect(doc.layers).toMatchObject([
      {
        type: 'group',
        layers: [
          {
            type: 'path',
            name: 'Path',
            d: lower,
            paint: { fill: 'currentColor', 'fill-rule': 'evenodd', 'clip-rule': 'evenodd' },
          },
          { type: 'path', name: 'Path 2', paint: { fill: 'currentColor' } },
        ],
      },
    ]);
    expect(exportRecipeDocument(await open(doc), 'wrapper')).toEqual(doc);
  });

  it('keeps a variable on the correct gradient stop when both stops have the same color', async () => {
    const src = `<svg viewBox="0 0 24 24">
      <defs><linearGradient id="g">
        <stop offset="0" stop-color="#112233"/><stop offset="1" stop-color="#112233"/>
      </linearGradient></defs>
      <path fill="url(#g)" d="M0 0H10V10Z"/><circle fill="#ffffff" r="4"/>
    </svg>`;
    const state = await open({
      $version: 1,
      variables: { Tint: '#112233' },
      layers: [{ type: 'image', src, name: 'Logo', styles: { 1: '$Tint' } }],
    });
    const doc = exportRecipeDocument(detach(state), 'wrapper');
    expect(doc.layers).toMatchObject([
      { type: 'group', layers: [{ type: 'ellipse' }, { type: 'image', styles: { 1: '$Tint' } }] },
    ]);
    expect(exportRecipeDocument(await open(doc), 'wrapper')).toEqual(doc);
  });

  it('isolates gradient artwork alongside native shapes and refuses unsafe shared effects', async () => {
    const source = gradient(24).svg.replace('</svg>', '<rect width="7" height="7"/></svg>');
    const doc = exportRecipeDocument(detach(await openSvg(source)), 'wrapper');
    expect(doc.layers).toMatchObject([{ type: 'group', layers: [{ type: 'rectangle' }, { type: 'image' }] }]);
    expect(JSON.stringify(doc.assets)).toContain('linearGradient');
    expect(JSON.stringify(doc.assets)).not.toContain('<rect');
    const unsafe = await openSvg(svg.replace('<g id=', '<g opacity=".4" id='));
    expect(() => detach(unsafe)).toThrow(/shared group effect/);
    const huge = await openSvg('<svg viewBox="0 0 64 64">' + '<circle r="1"/>'.repeat(80) + '</svg>');
    expect(() => detach(huge)).toThrow(/64-layer limit/);
  });
});
