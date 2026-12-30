import path from 'node:path';

import {
  composeVectorFavicon,
  deriveMonochromeSvg,
  deriveRenderVariant,
  exportNativeRecipe,
  loadAndResolveRecipe,
  parseRecipeDocument,
  renderSvgToPng,
  validateSvg,
} from '@icon-studio/core';
import type { IconConfigV1, ImageLayerSpec, LayerSpec, NativeRecipe } from '@icon-studio/core';
import { Effect } from 'effect';
import sharp from 'sharp';
import { describe, expect, it } from 'vite-plus/test';

import { GlyphSvg, RingSvg, TinyPng, runFailure, writeProject } from './helpers.ts';

const TwoLayerConfig: IconConfigV1 = {
  schemaVersion: 1,
  recipe: {
    name: 'Orbit',
    background: { hue: 210 },
    layers: [
      { name: 'Glyph', src: 'glyph.svg', layout: { scale: 60 }, liquidGlass: { refraction: { enabled: true } } },
      { name: 'Ring', src: 'ring.svg', opacity: 80 },
    ],
  },
  assets: { foregroundLayer: 'Glyph' },
  targets: {
    android: { enclosure: 'square', padding: 10, foregroundScale: 0.8 },
    pwa: { enclosure: 'transparent' },
    web: { enclosure: 'square' },
  },
};

async function resolveProject(
  config: IconConfigV1 | NativeRecipe,
  files: Readonly<Record<string, string | Uint8Array>> = {},
) {
  const dir = await writeProject({
    'icon.json': JSON.stringify(config),
    'glyph.svg': GlyphSvg,
    'ring.svg': RingSvg,
    ...files,
  });
  return Effect.runPromise(loadAndResolveRecipe(path.join(dir, 'icon.json')));
}

function imageLayers(layers: ReadonlyArray<LayerSpec> | undefined): ReadonlyArray<ImageLayerSpec> {
  return (layers ?? []).flatMap((layer) => (layer.type === 'group' ? (layer.layers ?? []) : [layer]));
}

function svg(body: string, attributes = 'viewBox="0 0 1024 1024"') {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
}

describe('parseRecipeDocument', () => {
  it('normalizes a native Liquid Composer recipe to a wrapper', async () => {
    const parsed = await Effect.runPromise(parseRecipeDocument({ name: 'Plain', layers: [{ name: 'A' }] }));

    expect(parsed.format).toBe('native');
    expect(parsed.config).toEqual({ schemaVersion: 1, recipe: { name: 'Plain', layers: [{ name: 'A' }] } });
  });

  it('reports each invalid field with its path', async () => {
    const error = await runFailure(
      parseRecipeDocument({
        schemaVersion: 1,
        recipe: {
          layers: [
            { name: 'A', fill: { type: 'solid', color: 'red' }, liquidGlass: { effects: { glow: 3 } } },
            { name: 'A', opacity: 140 },
          ],
        },
        targets: { watchos: {} },
        extra: true,
      }),
    );

    expect(error._tag).toBe('RecipeError');
    expect(error.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'recipe.layers.0.fill.color',
          message: 'Expected a #rrggbb or #rrggbbaa color',
        }),
        expect.objectContaining({ path: 'recipe.layers.0.liquidGlass.effects.glow', code: 'unknown_effect' }),
        expect.objectContaining({ path: 'recipe.layers.1.opacity' }),
        expect.objectContaining({ path: 'targets.watchos', code: 'unknown_target' }),
        expect.objectContaining({ path: 'extra', code: 'unknown_field' }),
      ]),
    );
  });

  it('rejects duplicate layer names', async () => {
    const error = await runFailure(parseRecipeDocument({ layers: [{ name: 'A' }, { name: ' A ' }] }));

    expect(error.issues).toEqual([expect.objectContaining({ path: 'layers.1.name', code: 'duplicate_name' })]);
  });

  it('rejects wrapper references to layers that do not exist', async () => {
    const error = await runFailure(
      parseRecipeDocument({
        schemaVersion: 1,
        recipe: { layers: [{ name: 'Glyph' }] },
        assets: { foregroundLayer: 'Missing' },
        targets: { ios: { layerOverrides: { Ghost: { visible: false } } } },
      }),
    );

    expect(error.issues.map((issue) => issue.path)).toEqual([
      'assets.foregroundLayer',
      'targets.ios.layerOverrides.Ghost',
    ]);
  });

  it('asks for schemaVersion when a wrapper omits it', async () => {
    const error = await runFailure(parseRecipeDocument({ recipe: { layers: [] } }));

    expect(error.issues).toEqual([expect.objectContaining({ path: 'schemaVersion', code: 'missing_key' })]);
  });
});

describe('validateSvg', () => {
  it.each([
    ['a script', svg('<script>alert(1)</script>'), 'svg_script'],
    ['an event handler', svg('<rect onload="x()" width="1" height="1"/>'), 'svg_event_handler'],
    ['a javascript: link', svg('<a href="javascript:x()"><rect width="1" height="1"/></a>'), 'svg_script_uri'],
    ['foreignObject', svg('<foreignObject><div/></foreignObject>'), 'svg_foreign_object'],
    ['a remote image', svg('<image href="https://example.com/a.png"/>'), 'svg_external_resource'],
    ['a protocol-relative link', svg('<use xlink:href="//cdn.example/a.svg#x"/>'), 'svg_external_resource'],
    ['a sibling file', svg('<image href="photo.png"/>'), 'svg_external_resource'],
    ['a CSS url()', svg('<style>rect{fill:url(http://x/y)}</style>'), 'svg_external_resource'],
    ['a CSS @import', svg('<style>@import "x.css";</style>'), 'svg_external_resource'],
    ['live text', svg('<text>Hi</text>'), 'svg_text'],
    ['a missing viewBox', svg('<rect/>', 'width="10" height="10"'), 'svg_viewbox'],
    ['a zero viewBox', svg('<rect/>', 'viewBox="0 0 0 10"'), 'svg_viewbox'],
    ['a non-SVG document', '<html><body/></html>', 'svg_not_svg'],
  ])('rejects %s', async (_label, content, code) => {
    const error = await runFailure(validateSvg(content, 'art.svg'));

    expect(error.issues.map((issue) => issue.code)).toContain(code);
  });

  it('accepts self-contained artwork and reads its geometry', async () => {
    const result = await Effect.runPromise(
      validateSvg(
        svg('<rect fill="url(#g)"/><use href="#g"/>', 'viewBox="0 0 512 256" width="2in" height="1in"'),
        'a.svg',
      ),
    );

    expect(result.viewBox).toEqual({ minX: 0, minY: 0, width: 512, height: 256 });
    expect(result.naturalSize).toEqual({ width: 144, height: 72 });
    expect(result.inner).toBe('<rect fill="url(#g)"/><use href="#g"/>');
    expect(result.warnings).toEqual([]);
  });

  it.each([
    [
      'unclosed tag',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><g><circle cx="512" cy="512" r="100"/></svg>',
    ],
    ['mismatched closing tag', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><g></rect></svg>'],
    [
      'adjacent attributes',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"width="1024"><rect width="1024" height="1024"/></svg>',
    ],
    [
      'undefined entity',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><title>&bogus;</title></svg>',
    ],
  ])('rejects malformed XML (%s)', async (_label, markup) => {
    expect(await runFailure(validateSvg(markup, 'bad.svg'))).toMatchObject({
      _tag: 'AssetError',
      issues: [expect.objectContaining({ code: 'svg_malformed' })],
    });
  });

  it('accepts whitespace in closing </svg > and ignores </svg> inside trailing comments', async () => {
    const markup =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><circle cx="512" cy="512" r="100"/></svg > <!-- </svg> -->';
    const parsed = await Effect.runPromise(validateSvg(markup, 'ok.svg'));
    expect(parsed.inner).toBe('<circle cx="512" cy="512" r="100"/>');
  });
});

describe('loadAndResolveRecipe', () => {
  it('inlines files relative to the recipe and hashes every input', async () => {
    const resolved = await resolveProject(TwoLayerConfig, { 'photo.png': TinyPng });

    const [glyph, ring] = imageLayers(resolved.recipe.layers);
    expect(glyph?.src).toBe(GlyphSvg);
    expect(ring?.src).toBe(RingSvg);
    expect(resolved.layerAssets['layers.0']).toMatchObject({ kind: 'svg', defaultScale: 100 });
    expect(Object.keys(resolved.hashes.files).toSorted()).toEqual(['glyph.svg', 'ring.svg']);
    expect(resolved.hashes.recipe).toMatch(/^[0-9a-f]{64}$/);
  });

  it('inlines raster layers as data URLs with their pixel size', async () => {
    const resolved = await resolveProject({ layers: [{ name: 'Photo', src: 'photo.png' }] }, { 'photo.png': TinyPng });

    expect(imageLayers(resolved.recipe.layers)[0]?.src).toMatch(/^data:image\/png;base64,/);
    expect(resolved.layerAssets['layers.0']).toEqual({
      kind: 'raster',
      mimeType: 'image/png',
      width: 1,
      height: 1,
      defaultScale: 1,
    });
  });

  it('rejects an unsafe layer SVG', async () => {
    const dir = await writeProject({
      'icon.json': JSON.stringify({ layers: [{ name: 'Bad', src: 'bad.svg' }] }),
      'bad.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script/></svg>',
    });

    const error = await runFailure(loadAndResolveRecipe(path.join(dir, 'icon.json')));

    expect(error).toMatchObject({ _tag: 'AssetError', assetPath: path.join(dir, 'bad.svg') });
  });

  it('validates target background SVGs', async () => {
    const dir = await writeProject({
      'icon.json': JSON.stringify({ ...TwoLayerConfig, targets: { ios: { background: { src: 'plate.svg' } } } }),
      'glyph.svg': GlyphSvg,
      'ring.svg': RingSvg,
      'plate.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>',
    });

    const error = await runFailure(loadAndResolveRecipe(path.join(dir, 'icon.json')));

    expect(error).toMatchObject({ _tag: 'AssetError', issues: [expect.objectContaining({ code: 'svg_viewbox' })] });
  });

  it('reports a missing file as an IoError', async () => {
    const dir = await writeProject({ 'icon.json': JSON.stringify({ layers: [{ name: 'Gone', src: 'gone.svg' }] }) });

    const error = await runFailure(loadAndResolveRecipe(path.join(dir, 'icon.json')));

    expect(error).toMatchObject({ _tag: 'IoError', path: path.join(dir, 'gone.svg') });
  });
});

describe('exportNativeRecipe', () => {
  it('emits a plain native recipe with no compiler fields', async () => {
    const resolved = await resolveProject(TwoLayerConfig);
    const native = exportNativeRecipe(resolved);

    const parsed = await Effect.runPromise(parseRecipeDocument(native));

    expect(parsed.format).toBe('native');
    expect(Object.keys(native).toSorted()).toEqual(['background', 'layers', 'name']);
    expect(JSON.stringify(native)).not.toMatch(/schemaVersion|targets|foregroundLayer/);
  });

  it('keeps file paths when assets are not embedded', async () => {
    const resolved = await resolveProject(TwoLayerConfig);

    expect(imageLayers(exportNativeRecipe(resolved, { embedAssets: false }).layers)[0]?.src).toBe('glyph.svg');
  });
});

describe('deriveRenderVariant', () => {
  it('keeps the squircle plate for squircle targets', async () => {
    const resolved = await resolveProject(TwoLayerConfig);

    const variant = deriveRenderVariant(resolved, { target: 'ios', size: 1024 });

    expect(variant.bare).toBe(false);
    expect(variant.recipe.layers).toHaveLength(2);
    expect(variant.recipe.background).toEqual({ hue: 210 });
  });

  it('draws the plate as a flat bottom layer for square targets', async () => {
    const resolved = await resolveProject(TwoLayerConfig);

    const variant = deriveRenderVariant(resolved, { target: 'android', size: 512 });
    const plate = variant.recipe.layers?.at(-1);
    const plateSrc = plate && plate.type !== 'group' ? (plate.src ?? '') : '';

    expect(variant.bare).toBe(true);
    expect(plate).toMatchObject({ layout: { x: 0, y: 0, scale: 100 }, liquidGlass: { enabled: false } });
    // Independently check the synthesized plate is a valid 1024x1024 gradient SVG covering the full canvas.
    await expect(Effect.runPromise(validateSvg(plateSrc, 'plate.svg'))).resolves.toMatchObject({
      viewBox: { minX: 0, minY: 0, width: 1024, height: 1024 },
    });
    expect(plateSrc).toMatch(/<linearGradient[\s\S]*stop-color="hsl\(210,/);
    expect(plateSrc).toMatch(/<rect[^>]*width="1024"[^>]*height="1024"/);
  });

  it('applies padding and foreground scale around the center', async () => {
    const resolved = await resolveProject(TwoLayerConfig);

    const variant = deriveRenderVariant(resolved, { target: 'android', size: 512 });
    const [glyph, ring] = imageLayers(variant.recipe.layers);

    // (1 - 2 × 10%) × 0.8 = 0.64 of each layer's own scale.
    expect(glyph?.layout?.scale).toBeCloseTo(60 * 0.64);
    expect(ring?.layout?.scale).toBeCloseTo(100 * 0.64);
  });

  it('renders only the foreground for transparent targets', async () => {
    const resolved = await resolveProject(TwoLayerConfig);

    const variant = deriveRenderVariant(resolved, { target: 'pwa', size: 256 });

    expect(variant.bare).toBe(true);
    expect(variant.recipe.layers).toHaveLength(2);
  });

  it('disables refraction and blur on request', async () => {
    const resolved = await resolveProject(TwoLayerConfig);

    const variant = deriveRenderVariant(resolved, { target: 'ios', size: 64, disableRefractionAndBlur: true });

    expect(imageLayers(variant.recipe.layers)[0]?.liquidGlass).toMatchObject({
      refraction: { enabled: false },
      blur: { enabled: false },
    });
    expect(variant.warnings).toEqual([expect.stringMatching(/refraction and background blur are disabled/)]);
  });

  it('skips the adaptive icon warning when visible artwork uses neither effect', async () => {
    const resolved = await resolveProject({
      layers: [
        { name: 'Logo', src: 'glyph.svg' },
        { name: 'Hidden', src: 'ring.svg', visible: false, liquidGlass: { blur: { enabled: true } } },
        { name: 'Plain', src: 'ring.svg', liquidGlass: { enabled: false, refraction: { enabled: true } } },
      ],
    });
    const variant = deriveRenderVariant(resolved, { target: 'android', size: 432, disableRefractionAndBlur: true });
    expect(variant.warnings).toEqual([]);
  });

  it('keys variants by everything that changes pixels', async () => {
    const resolved = await resolveProject(TwoLayerConfig);
    const key = (request: Parameters<typeof deriveRenderVariant>[1]) =>
      deriveRenderVariant(resolved, request).variantKey;

    expect(key({ target: 'ios', size: 1024 })).toBe(key({ target: 'macos', size: 1024 }));
    expect(key({ target: 'ios', size: 1024 })).not.toBe(key({ target: 'ios', size: 512 }));
    expect(key({ target: 'ios', size: 1024 })).not.toBe(key({ target: 'ios', size: 1024, appearance: 'dark' }));
    expect(key({ target: 'ios', size: 1024 })).not.toBe(key({ target: 'android', size: 1024 }));
  });
});

describe('composeVectorFavicon', () => {
  it('stacks the plate and layers bottom to top with collision-free IDs', async () => {
    const resolved = await resolveProject(TwoLayerConfig);

    const { svg: composed, warnings } = composeVectorFavicon(resolved);
    const ids = [...composed.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1] ?? '');
    const refs = [...composed.matchAll(/url\(#([^)]+)\)/g)].map((match) => match[1] ?? '');
    const idSet = new Set(ids);

    // Both GlyphSvg and RingSvg define id="shade"; the composed SVG must keep every ID unique and resolvable.
    expect(ids.length).toBeGreaterThanOrEqual(3);
    expect(idSet.size).toBe(ids.length);
    expect(refs.every((ref) => idSet.has(ref))).toBe(true);

    // Visual stacking order: background plate < ring (lower layer) < glyph (top layer).
    const backgroundPos = composed.indexOf('<rect width="1024" height="1024"');
    const ringPos = composed.indexOf('stroke-width="60"');
    const glyphPos = composed.indexOf('r="300"');
    expect(backgroundPos).toBeGreaterThan(0);
    expect(backgroundPos).toBeLessThan(ringPos);
    expect(ringPos).toBeLessThan(glyphPos);
    expect(composed).toContain('opacity="0.8"');
    expect(warnings).toEqual([]);
    await expect(Effect.runPromise(validateSvg(composed, 'favicon.svg'))).resolves.toBeDefined();
  });

  it('preserves vector edges and shades the lower part of the artwork through glass', async () => {
    const src = svg('<path d="M200 128H824V896H200Z" fill="#FFFFFF"/>');
    async function sample(enabled: boolean) {
      const resolved = await resolveProject({
        background: { colors: ['#000000', '#000000'] },
        layers: [{ name: 'Tile', src, liquidGlass: { enabled, translucency: { value: 80 } } }],
      });
      const { svg: vector } = composeVectorFavicon(resolved);
      expect(vector).toContain('M200 128H824V896H200Z');
      expect(vector).not.toMatch(/<image|data:image/i);
      const png = await Effect.runPromise(renderSvgToPng(vector, 64, { alpha: 'preserve' }));
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      return (y: number) => data[(64 * y + 32) * info.channels] ?? 0;
    }
    const flat = await sample(false);
    const glass = await sample(true);
    expect(flat(48)).toBe(255);
    expect(glass(16)).toBeGreaterThan(200);
    expect(glass(48)).toBeLessThan(140);
    expect(glass(48)).toBeGreaterThan(30);
  });

  it('blurs and bends lower artwork only inside a glass silhouette', { timeout: 30_000 }, async () => {
    const tile = svg('<path d="M200 128H824V896H200Z" fill="#fff"/>');
    const stripe = svg('<rect width="248" height="1024" fill="#fff"/>');
    async function sample(blur: number, refraction: number) {
      const resolved = await resolveProject({
        background: { colors: ['#000000', '#000000'] },
        layers: [
          {
            name: 'Lens',
            src: tile,
            liquidGlass: {
              specular: false,
              shadow: { enabled: false },
              translucency: { value: 100 },
              blur: { enabled: blur > 0, value: blur },
              refraction: { enabled: refraction > 0 },
              effects: { refraction, bevel: 5 },
            },
          },
          { name: 'Stripe', src: stripe, liquidGlass: { enabled: false } },
        ],
      });
      const { svg: vector } = composeVectorFavicon(resolved);
      expect(vector).not.toMatch(/<image|data:image/i);
      await Effect.runPromise(validateSvg(vector, 'favicon.svg'));
      const png = await Effect.runPromise(renderSvgToPng(vector, 256, { alpha: 'preserve' }));
      const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
      return (x: number, y: number) => data[(y * 256 + x) * info.channels] ?? 0;
    }
    const plain = await sample(0, 0);
    const blurred = await sample(70, 0);
    const bent = await sample(0, 80);
    // The stripe ends at x=62. Its edge softens through glass, and bends near the left rim.
    expect(blurred(66, 184)).toBeGreaterThan(plain(66, 184) + 35);
    expect(bent(52, 184)).toBeLessThan(plain(52, 184) - 90);
    for (const pixel of [blurred, bent]) {
      expect(pixel(60, 24)).toBe(plain(60, 24));
      expect(pixel(66, 24)).toBe(plain(66, 24));
    }
  });

  it('skips raster layers instead of embedding them', async () => {
    const config: IconConfigV1 = {
      schemaVersion: 1,
      recipe: {
        layers: [
          { name: 'Glyph', src: 'glyph.svg' },
          { name: 'Photo', src: 'photo.png' },
        ],
      },
    };
    const resolved = await resolveProject(config, { 'photo.png': TinyPng });

    const { svg: composed, warnings } = composeVectorFavicon(resolved);

    expect(composed).not.toMatch(/<image|data:image\/png/);
    expect(warnings).toContainEqual(expect.stringMatching(/raster layer "Photo" was skipped/));
  });

  it('uses assets.favicon verbatim', async () => {
    const favicon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>';
    const config: IconConfigV1 = { ...TwoLayerConfig, assets: { favicon: 'favicon.svg' } };
    const resolved = await resolveProject(config, { 'favicon.svg': favicon });

    expect(composeVectorFavicon(resolved)).toEqual({ svg: favicon, warnings: [] });
  });
});

describe('deriveMonochromeSvg', () => {
  it('silhouettes the configured foreground layer in white', async () => {
    const resolved = await resolveProject(TwoLayerConfig);

    const { svg: monochrome } = deriveMonochromeSvg(resolved);

    expect(monochrome).not.toBeNull();
    await expect(Effect.runPromise(validateSvg(monochrome ?? '', 'monochrome.svg'))).resolves.toBeDefined();
    expect(monochrome).not.toContain('stroke-width="60"');
    // Rasterize the derived monochrome SVG and verify the observable white silhouette on a transparent canvas.
    const png = await Effect.runPromise(renderSvgToPng(monochrome ?? '', 64, { alpha: 'preserve' }));
    const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const center = (32 * info.width + 32) * 4;
    expect([data[center], data[center + 1], data[center + 2], data[center + 3]]).toEqual([255, 255, 255, 255]);
    expect(data[3]).toBe(0);
  });

  it('returns null when the foreground is ambiguous', async () => {
    const resolved = await resolveProject({ ...TwoLayerConfig, assets: {} });

    const result = deriveMonochromeSvg(resolved);

    expect(result.svg).toBeNull();
    expect(result.warnings).toEqual([expect.stringMatching(/2 visible layers \(Glyph, Ring\)/)]);
  });

  it('uses Android layer overrides for visibility and layout', async () => {
    const config: IconConfigV1 = {
      ...TwoLayerConfig,
      assets: {},
      targets: {
        android: {
          layerOverrides: {
            Ring: { visible: false },
            Glyph: { layout: { x: 10, y: -5 } },
          },
        },
      },
    };
    const resolved = await resolveProject(config);

    const result = deriveMonochromeSvg(resolved);

    expect(result.source).toBe('derived');
    expect(result.svg).not.toBeNull();
    // x: 10% -> centerX = 512 + 102.4 = 614.4, y: -5% -> centerY = 512 - 51.2 = 460.8
    expect(result.svg).toContain('translate(614.4 460.8)');
  });
});
