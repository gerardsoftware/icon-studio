import { describe, expect, it } from 'vite-plus/test';
import { DefaultPreset } from '#presets/presets';
import { buildImportAction } from '#studio/import';
import { planOptimization } from '#studio/optimize';
import { createStudioState, isLocked, serializeRecipe, studioReducer } from '#studio/state';
import type { StudioState, ImportedFile } from '#studio/state';
import { checkRecipe } from '#studio/validation';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <defs><linearGradient id="sun"><stop stop-color="#ff0"/></linearGradient></defs>
  <path id="deleted" d="M0 0L12 12L0 24Z"/>
  <g transform="translate(1 2)">
    <path id="edge" fill="none" stroke="#112233" d="M1 1H20"/>
    <circle id="dot" cx="8" cy="4" r="2" fill="url(#sun)"/>
  </g>
</svg>`;
const old = {
  $version: 1,
  name: 'Badge',
  assets: { logo: { svg } },
  variables: { Brand: '#884411' },
  background: { fill: '#223344' },
  layers: [
    {
      type: 'vector',
      id: 'edge',
      name: 'Edge',
      asset: 'logo',
      element: 'edge',
      styles: { 0: 3, 1: '$Brand' },
      scale: 72,
      effects: { glass: { enabled: true, blur: 30 } },
    },
  ],
  variants: {
    dark: { name: 'Dark', layers: { edge: { styles: { 1: '#FFFF00' } } } },
    mono: { name: 'Mono', type: 'monochrome', layers: { edge: { visible: false } } },
  },
};

async function open(doc: unknown, files: ReadonlyArray<ImportedFile> = []) {
  const action = await buildImportAction([{ path: 'icon.json', content: JSON.stringify(doc) }, ...files]);
  return studioReducer(createStudioState(DefaultPreset), action);
}

function optimize(state: StudioState) {
  const plan = planOptimization(state);
  if (!plan) {
    throw new Error('Expected a convertible SVG');
  }
  return studioReducer(state, { type: 'optimize', plan });
}

describe('Optimize Recipe', () => {
  it('removes deleted SVG geometry, preserves the current edit session and undoes in one step', async () => {
    const opened = await open(old);
    const locked = studioReducer(opened, { type: 'toggle-lock', index: 0 });
    const before = studioReducer(locked, { type: 'select-variant', id: 'dark' });
    const after = optimize(before);
    expect(after.design).toBe('dark');
    expect(isLocked(after, 0)).toBe(true);
    expect(after.past).toHaveLength(before.past.length + 1);
    const text = serializeRecipe(after, 'wrapper');
    expect(text).not.toContain('deleted');
    expect(JSON.parse(text)).not.toHaveProperty('assets');
    expect(JSON.parse(text).layers).toMatchObject([
      {
        type: 'path',
        id: 'edge',
        name: 'Edge',
        transform: 'translate(1 2)',
        scale: 72,
        paint: { stroke: '#884411', 'stroke-width': '3' },
        styles: { 0: '$Brand' },
        effects: { glass: { enabled: true, blur: 30 } },
      },
    ]);
    expect(JSON.parse(text).variants).toMatchObject({
      dark: { layers: { edge: { styles: { 0: '#FFFF00' } } } },
      mono: { layers: { edge: { visible: false } } },
    });
    expect(planOptimization(after)).toBeUndefined();
    const undone = studioReducer(after, { type: 'undo' });
    expect(undone.config).toBe(before.config);
    expect(serializeRecipe(undone, 'wrapper')).toEqual(serializeRecipe(before, 'wrapper'));
    expect(serializeRecipe(studioReducer(undone, { type: 'redo' }), 'wrapper')).toBe(text);
    const reopened = await open(JSON.parse(text));
    expect(serializeRecipe(reopened, 'wrapper')).toBe(text);
    expect(await checkRecipe(reopened)).toMatchObject({ ok: true });
    for (const project of [after, reopened]) {
      const edited = studioReducer(project, { type: 'update-variable', index: 0, color: '#123456' });
      expect(edited.config.recipe.layers?.[0]).toMatchObject({
        src: expect.stringContaining('stroke="#123456" stroke-width="3"'),
      });
      expect(edited.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
        src: expect.stringContaining('stroke="#FFFF00" stroke-width="3"'),
      });
    }
  });

  it('keeps a gradient SVG with its definitions and preserves folders and independent Dark artwork', async () => {
    const original = await open({
      ...old,
      variants: { dark: { name: 'Dark', layers: { line: { asset: 'logo', element: 'deleted' } } } },
      layers: [
        {
          type: 'group',
          name: 'Badge',
          layers: [
            { type: 'vector', asset: 'logo', element: 'dot', name: 'Sun' },
            {
              type: 'vector',
              asset: 'logo',
              element: 'edge',
              name: 'Line',
              id: 'line',
            },
          ],
        },
      ],
    });
    const after = optimize(original);
    const doc = JSON.parse(serializeRecipe(after, 'wrapper'));
    expect(doc.layers[0]).toMatchObject({
      type: 'group',
      name: 'Badge',
      layers: [
        { type: 'image', name: 'Sun' },
        { type: 'path', name: 'Line', id: 'line' },
      ],
    });
    expect(doc.variants.dark.layers.line.shape).toMatchObject({ type: 'path', d: 'M0 0L12 12L0 24Z' });
    expect(Object.keys(doc.assets)).toHaveLength(1);
    const isolated = doc.assets[doc.layers[0].layers[0].asset].svg;
    expect(isolated).toContain('<linearGradient');
    expect(isolated).not.toMatch(/deleted|edge/);
    const reopened = await open(doc);
    expect(planOptimization(reopened)).toBeUndefined();
    expect(await checkRecipe(reopened)).toMatchObject({ ok: true });
  });

  it('converts a single embedded image and leaves assets used by other outputs intact', async () => {
    const source = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>';
    const original = await open({
      $version: 1,
      assets: { badge: { svg: source } },
      favicon: { asset: 'badge' },
      layers: [{ type: 'image', asset: 'badge' }],
    });
    const after = optimize(original);
    expect(JSON.parse(serializeRecipe(after, 'wrapper'))).toMatchObject({
      layers: [{ type: 'ellipse', width: 16, height: 16 }],
      assets: { badge: { svg: source } },
      favicon: { asset: 'badge' },
    });
    expect(planOptimization(after)).toBeUndefined();
  });

  it('retains Dark variable bindings inside a composite and ignores a plan for an older edit', async () => {
    const original = await open({
      ...old,
      variants: { dark: { name: 'Dark', layers: { line: { styles: { 1: '$Brand' } } } } },
      layers: [
        {
          type: 'group',
          name: 'Frame',
          composite: true,
          layers: [{ type: 'vector', asset: 'logo', element: 'edge', name: 'Line', id: 'line' }],
        },
      ],
    });
    const plan = planOptimization(original);
    if (!plan) {
      throw new Error('Expected a convertible SVG');
    }
    const renamed = studioReducer(original, { type: 'rename', name: 'Draft' });
    expect(studioReducer(renamed, { type: 'optimize', plan })).toBe(renamed);
    const updated = studioReducer(optimize(original), { type: 'update-variable', index: 0, color: '#ABCDEF' });
    expect(updated.config.variants?.dark?.design?.recipe.layers?.[0]).toMatchObject({
      layers: [{ src: expect.stringContaining('stroke="#ABCDEF"') }],
    });
    const doc = JSON.parse(serializeRecipe(updated, 'wrapper'));
    expect(doc.layers[0].layers[0]).toMatchObject({ type: 'path', id: 'line' });
    expect(doc.variants.dark.layers.line.styles).toEqual({ 0: '$Brand' });
    expect(doc).not.toHaveProperty('assets');
    expect(await checkRecipe(await open(doc))).toMatchObject({ ok: true });
  });

  it('skips external artwork, existing shapes and indivisible images', async () => {
    const original = await open(
      {
        $version: 1,
        assets: { logo: { src: 'original.svg' }, whole: { svg } },
        layers: [
          { type: 'vector', asset: 'logo', element: 'edge' },
          { type: 'image', asset: 'whole' },
          { type: 'ellipse', width: 8, height: 8 },
        ],
      },
      [{ path: 'original.svg', content: svg }],
    );
    expect(planOptimization(original)).toBeUndefined();
  });
});
