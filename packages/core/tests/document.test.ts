import { readFile } from 'node:fs/promises';
import {
  deriveRenderVariant,
  exportNativeRecipe,
  IconDocumentSchema,
  listSvgStyles,
  resolveRecipeFromMemory,
  validateResolvedRecipe,
  writeDocument,
} from '@icon-studio/core';
import type { IconDocument } from '@icon-studio/core';
import { Effect, Schema } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { runFailure } from './helpers.ts';

const Mark =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path id="body" d="M32 22L50 56H14Z"/><circle id="dot" cx="32" cy="12" r="6"/></svg>';
const Files = new Map([['assets/mark.svg', Mark]]);
const Dot = { id: 'highlight', name: 'Highlight', type: 'vector', asset: 'mark', element: 'dot' } as const;
const Beacon = {
  $version: 1,
  name: 'Beacon',
  assets: { mark: { src: 'assets/mark.svg' } },
  variables: { brand: '#145792' },
  background: { fill: '$brand' },
  variants: {
    night: {
      name: 'Night',
      background: { fill: '#111111' },
      layers: { highlight: { fill: '$brand', effects: { glass: { blur: 10 } } } },
    },
    mono: { name: 'Themed', type: 'monochrome', layers: { highlight: { visible: false } } },
    quiet: { name: 'Quiet', layers: { highlight: { opacity: 80 } } },
  },
  layers: [
    {
      type: 'group',
      id: 'logo',
      layers: [
        {
          ...Dot,
          scale: 78,
          fill: '#FFFFFF',
          effects: { glass: { shadow: 30, blur: 20, refraction: 40 } },
        },
        { id: 'body', type: 'vector', asset: 'mark', element: 'body' },
      ],
    },
  ],
  targets: { android: { variant: 'quiet', monochrome: 'mono' } },
} satisfies IconDocument;

describe('Icon Studio documents', () => {
  it('loads shared artwork by element ID and resolves overrides without leaking editor metadata', async () => {
    const result = await Effect.runPromise(resolveRecipeFromMemory(Beacon, Files));
    expect(validateResolvedRecipe(result).layers.map((entry) => entry.path)).toEqual([
      'layers.0',
      'layers.0.layers.0',
      'layers.0.layers.1',
    ]);
    expect(result.recipe.background).toEqual({ colors: ['#145792', '#145792'] });
    expect(result.recipe.layers).toMatchObject([
      { src: expect.stringContaining('<circle'), liquidGlass: { blur: { value: 20 }, effects: { refraction: 40 } } },
      { src: expect.stringContaining('<path') },
    ]);
    expect(result.variants?.night?.recipe.layers?.[0]).toMatchObject({
      fill: { type: 'solid', color: '#145792' },
      layout: { scale: 78 },
      liquidGlass: { blur: { value: 10 }, shadow: { value: 30 } },
    });
    expect(result.config.variants?.mono?.monoLayers?.[0]).toEqual({ visible: false });
    expect(result.config.variants?.quiet?.design?.recipe.layers?.[0]).toMatchObject({ opacity: 80 });
    for (const embedAssets of [true, false]) {
      const layer = exportNativeRecipe(result, { embedAssets }).layers?.[0];
      expect(layer).not.toHaveProperty('artwork');
      expect(layer).not.toHaveProperty('id');
    }
    const saved = writeDocument(result.config, (src) => Files.get(src) ?? src);
    expect(saved.assets).toEqual({ mark: { svg: Mark } });
    expect(saved.targets).toEqual(Beacon.targets);
    expect(saved.variants).toEqual(Beacon.variants);
    const reopened = await Effect.runPromise(resolveRecipeFromMemory(saved, new Map()));
    expect(reopened.recipe).toEqual(result.recipe);
    expect(reopened.variants?.night?.recipe).toEqual(result.variants?.night?.recipe);
  });

  it.each([
    { transform: 'translate(0 0)" onclick="run()' },
    { paint: { fill: 'url(https://example.com/image.svg)' } },
    { paint: { stroke: 'red" onload="run()' } },
    { paint: { 'stroke-dasharray': '1 -2' } },
    { paint: { 'stroke-dasharray': '1" onload="run()' } },
    { strokePosition: 'inset' },
    { viewBox: [0, 0, -10, 10] },
  ])('rejects unsafe or invalid native shape data %o', (fields) => {
    const layer = { type: 'path', d: 'M0 0L1 1Z', ...fields };
    expect(Schema.is(IconDocumentSchema)({ $version: 1, layers: [layer] })).toBe(false);
  });

  it('keeps width edits and color bindings on the same style slots across stroke positions', async () => {
    const layers = (['center', 'inside', 'outside'] as const).map((strokePosition) => ({
      type: 'ellipse' as const,
      width: 48,
      height: 42,
      strokePosition,
      paint: {
        fill: '#000000',
        stroke: '#FFFFFF',
        'stroke-width': strokePosition === 'outside' ? '5%' : '5px',
        'stroke-dasharray': '4 2',
      },
      styles: { 0: '#AA0000', 1: '$ink', 2: 3.5 },
    }));
    const doc = { $version: 1, layers, variables: { ink: '#00FF00' } } satisfies IconDocument;
    const result = await Effect.runPromise(resolveRecipeFromMemory(doc, new Map()));
    for (const [index, layer] of (result.recipe.layers ?? []).entries()) {
      if (layer.type === 'group' || !layer.src) {
        throw new Error('Expected an SVG layer');
      }
      expect(listSvgStyles(layer.src).map(({ value }) => value)).toEqual([
        '#AA0000',
        '#00FF00',
        index === 2 ? '3.5%' : '3.5px',
      ]);
    }
    const saved = writeDocument(result.config);
    expect(saved).toMatchObject(doc);
    const reopened = await Effect.runPromise(resolveRecipeFromMemory(saved, new Map()));
    expect(reopened.recipe).toEqual(result.recipe);
  });

  it('keeps background gradient angles, coincident stops and per-design variables on save', async () => {
    const fill = {
      type: 'gradient',
      angle: 0,
      stops: [
        { offset: 0, color: '#040404' },
        { offset: 0.4, color: '$brand' },
        { offset: 0.4, color: '#112244' },
        { offset: 1, color: '#CCCCCC' },
      ],
    } as const;
    const background = { fill };
    const variants = {
      night: { name: 'Night', background: { fill: { ...fill, angle: 135, stops: fill.stops.slice(1) } } },
      app: { name: 'App', background: { fill: { ...fill, angle: 90, stops: fill.stops.slice(2) } } },
    };
    const targets = { android: { variant: 'app' } };
    const doc = {
      $version: 1,
      variables: Beacon.variables,
      background,
      variants,
      layers: [],
      targets,
    } satisfies IconDocument;
    const result = await Effect.runPromise(resolveRecipeFromMemory(doc, new Map()));
    expect(result.recipe.background).toMatchObject({
      angle: 0,
      stops: [fill.stops[0], { offset: 0.4, color: Beacon.variables.brand }, fill.stops[2], fill.stops[3]],
    });
    expect(result.variants?.night?.recipe.background).toMatchObject({
      angle: 135,
      stops: [{ offset: 0.4, color: Beacon.variables.brand }, fill.stops[2], fill.stops[3]],
    });
    expect(deriveRenderVariant(result, { target: 'android', size: 256 }).recipe.background).toEqual(
      variants.app.background.fill,
    );
    const saved = writeDocument(result.config);
    expect(saved).toMatchObject(doc);
    const reopened = await Effect.runPromise(resolveRecipeFromMemory(saved, new Map()));
    expect(reopened.recipe).toEqual(result.recipe);
    expect(reopened.variants?.night?.recipe).toEqual(result.variants?.night?.recipe);
  });

  it('omits transform noise while keeping a centered override on an offset layer', async () => {
    const resolved = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          layers: [{ type: 'rectangle', id: 'logo', width: 500, height: 500, x: 12, y: -2.18e-16 }],
          variants: { centered: { name: 'Centered', layers: { logo: { x: 7.59e-16, y: -2.48e-16, scale: 80 } } } },
        },
        new Map(),
      ),
    );
    const saved = writeDocument(resolved.config);
    expect(saved.layers[0]).not.toHaveProperty('y');
    expect(saved.variants?.centered?.layers?.logo).toEqual({ x: 0, scale: 80 });
  });

  it('keeps a folder visibility override after saving and reopening both types of variant', async () => {
    const layers = { logo: { visible: false } };
    const variants = {
      simple: { name: 'Simple', layers },
      mono: { name: 'Mono', type: 'monochrome', layers },
    };
    const resolved = await Effect.runPromise(resolveRecipeFromMemory({ ...Beacon, variants, targets: {} }, Files));
    const doc = writeDocument(resolved.config, (src) => Files.get(src) ?? src);
    const reopened = await Effect.runPromise(resolveRecipeFromMemory(doc, new Map()));
    expect(reopened.variants?.simple?.recipe.layers).toMatchObject([{ visible: false }, { visible: false }]);
    expect(reopened.config.variants?.mono?.monoLayers).toMatchObject([{ visible: false }, { visible: false }]);
    expect(reopened.recipe.layers?.every((layer) => layer.visible !== false)).toBe(true);
  });

  it('retains the two-color background shorthand and its variable references', async () => {
    const background = { fill: ['$brand', '#112244'] };
    const result = await Effect.runPromise(resolveRecipeFromMemory({ ...Beacon, background }, Files));
    expect(result.recipe.background).toEqual({ colors: [Beacon.variables.brand, '#112244'] });
    expect(writeDocument(result.config).background).toEqual(background);
  });

  it.each([1, 9])('rejects a background with %i gradient stops', async (count) => {
    const stops = Array.from({ length: count }, (_, i) => ({ offset: i / count, color: '#FFFFFF' }));
    const background = { fill: { type: 'gradient', stops } };
    const failure = await runFailure(resolveRecipeFromMemory({ ...Beacon, background }, Files));
    expect(failure.message).toContain('background.fill');
  });

  it('round-trips nested folders without letting shared glass absorb adjacent layers', async () => {
    const child = { type: 'ellipse', width: 240, height: 100 } as const;
    const project = {
      $version: 1,
      layers: [
        {
          type: 'group',
          name: 'Mark',
          sharedGlass: true,
          layers: [
            { type: 'group', name: 'Pair', sharedGlass: true, layers: [child, { ...child, rotation: 75 }] },
            child,
          ],
        },
        { ...child, name: 'Outside' },
      ],
    } satisfies IconDocument;
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(project, new Map()));
    expect(resolved.config.layerGroups).toMatchObject([
      { name: 'Mark', start: 0, count: 3 },
      { name: 'Pair', start: 0, count: 2 },
    ]);
    const saved = writeDocument(resolved.config);
    expect(saved.layers).toMatchObject(project.layers);
    const reopened = await Effect.runPromise(resolveRecipeFromMemory(saved, new Map()));
    expect(validateResolvedRecipe(reopened).layers.map((item) => item.path)).toEqual([
      'layers.0',
      'layers.0.layers.0',
      'layers.0.layers.0.layers.0',
      'layers.0.layers.0.layers.1',
      'layers.0.layers.1',
      'layers.1',
    ]);
    expect(deriveRenderVariant(reopened, { size: 256 }).recipe.layers).toMatchObject([
      { name: 'Mark', src: expect.stringContaining('rotate(75)') },
      { name: 'Outside' },
    ]);
  });

  it('keeps explicit zero rotation, Mono overrides, and target angles independent', async () => {
    const layers = [{ type: 'path', id: 'mark', d: 'M1 2 L3 4 Z', rotation: 30 }];
    const variants = {
      night: { name: 'Night', layers: { mark: { rotation: 0 } } },
      mono: { name: 'Mono', type: 'monochrome', layers: { mark: { rotation: -90 } } },
      web: { name: 'Web', layers: { mark: { rotation: 120 } } },
    };
    const targets = { web: { variant: 'web' } };
    const resolved = await Effect.runPromise(
      resolveRecipeFromMemory({ $version: 1, layers, targets, variants }, new Map()),
    );
    expect(writeDocument(resolved.config)).toMatchObject({ layers, targets, variants });
    expect(deriveRenderVariant(resolved, { size: 256, variant: 'night' }).recipe.layers).toMatchObject([
      { layout: { rotation: 0 } },
    ]);
    expect(deriveRenderVariant(resolved, { size: 256, target: 'web' }).recipe.layers).toMatchObject([
      { layout: { rotation: 120 } },
    ]);
  });

  it('keeps the source when styling a local SVG with alpha and pixel widths', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="5" stroke="#AA550080" stroke-width="3px"/></svg>';
    const files = new Map([['badge.svg', svg]]);
    const result = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          variables: { brand: '#14579280' },
          layers: [{ type: 'image', src: 'badge.svg', styles: { 0: '$brand', 1: 4 } }],
        },
        files,
      ),
    );
    expect(result.recipe.layers?.[0]).toMatchObject({
      src: expect.stringContaining('stroke="#14579280" stroke-width="4px"'),
    });
    const saved = writeDocument(result.config, (src) => files.get(src) ?? src);
    expect(saved).toMatchObject({ assets: { badge: { svg } }, layers: [{ styles: { 0: '$brand', 1: 4 } }] });
    expect((await Effect.runPromise(resolveRecipeFromMemory(saved, new Map()))).recipe).toEqual(result.recipe);
  });

  it('retains native geometry and inactive Mono edits without creating artwork files', async () => {
    const layers = [
      { type: 'ellipse', width: 300, height: 250, id: 'circle' },
      { type: 'rectangle', width: 600, height: 300, radius: 24 },
      { type: 'path', d: 'M32 22L50 56H14Z' },
    ];
    const variants = { themed: { name: 'Mono', type: 'monochrome', layers: { circle: { x: 25 } } } };
    const result = await Effect.runPromise(resolveRecipeFromMemory({ $version: 1, variants, layers }, new Map()));
    const saved = writeDocument(result.config);
    expect(saved).toMatchObject({ variants, layers });
    expect(saved.assets).toBeUndefined();
    expect(result.recipe.layers).toMatchObject([
      { src: expect.stringContaining('<ellipse') },
      { src: expect.stringContaining('rx="24"') },
      { src: expect.stringContaining('<path') },
    ]);
  });

  it.each([
    [{ layers: [Dot, Dot] }, /Duplicate layer id/],
    [{ layers: [{ ...Dot, rotation: 361 }] }, /rotation/],
    [{ layers: [{ ...Dot, asset: 'missing' }] }, /assets.missing/],
    [{ layers: [{ ...Dot, element: 'gone' }] }, /element.*gone/],
    [{ layers: [{ ...Dot, fill: '$missing' }] }, /Unknown color/],
    [{ assets: { mark: { svg: '<svg><script>bad()</script></svg>' } } }, /script/i],
    [{ $version: 2 }, /\$version/],
    [{ $schema: '  ' }, /\$schema/],
    [{ $schema: '' }, /\$schema/],
    [{ version: 1 }, /version/],
    [{ variants: { other: { name: 'Other', layers: { missing: { visible: false } } } } }, /Unknown layer id/],
    [{ targets: { web: { variant: 'missing' } } }, /Unknown variant/],
    [{ targets: { web: { variant: 'mono' } } }, /color variant/],
    [{ targets: { android: { monochrome: 'quiet' } } }, /monochrome variant/],
    [{ variants: { default: { name: 'Default' } } }, /Reserved variant/],
    [{ variants: { one: { name: 'Logo' }, two: { name: 'Logo' } } }, /unique variant name/],
    [{ dark: true }, /dark/],
    [{ targets: { web: { effects: 'none' } } }, /effects/],
  ] as const)('rejects invalid references and unsafe documents %#', async (patch, pattern) => {
    const failure = await runFailure(resolveRecipeFromMemory({ ...Beacon, ...patch }, Files));
    expect(failure.message).toMatch(pattern);
  });

  it('requires $version and keeps an optional schema reference outside the render plan', async () => {
    const source = { $schema: 'https://example.invalid/icon.schema.json', layers: [] };
    const error = await runFailure(resolveRecipeFromMemory(source, new Map()));
    expect(error.message).toContain('$version');
    const doc = { ...source, $version: 1 };
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(doc, new Map()));
    expect(writeDocument(resolved.config)).toEqual(doc);
    expect(exportNativeRecipe(resolved)).not.toHaveProperty('$schema');
    expect(writeDocument({ ...resolved.config, documentSchema: undefined })).not.toHaveProperty('$schema');
  });

  it('keeps editor completion aligned with runtime validation', async () => {
    const schema = JSON.parse(await readFile(new URL('../../../docs/icon.schema.json', import.meta.url), 'utf8'));
    const document = Schema.toJsonSchemaDocument(IconDocumentSchema, { onExcessProperty: 'error' });
    expect(schema).toMatchObject({ ...document.schema, $defs: document.definitions });
  });
});
