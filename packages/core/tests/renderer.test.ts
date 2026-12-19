import path from 'node:path';

import {
  SharpImageEngine,
  composeVectorFavicon,
  deriveMonochromeSvg,
  createRendererSession,
  createPreviewRenderer,
  DefaultRenderer,
  deriveRenderVariant,
  loadAndResolveRecipe,
  renderIconSurface,
} from '@icon-studio/core';
import type {
  AppearanceMode,
  GlassSpec,
  IconConfigV1,
  LayerSpec,
  NativeRecipe,
  RendererSession,
  ResolvedRecipe,
} from '@icon-studio/core';
import {
  createBrowserImageEngine,
  createIconPreviewRenderer,
  resolveRecipeFromMemory,
} from '@icon-studio/core/browser';
import { Effect } from 'effect';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vite-plus/test';

import { renderIconPng } from '#renderer/icon-renderer';
import { createSurface, findSurfaceInk, placeSurface, surfaceToPixels } from '#renderer/pixel-buffer';

import { GlyphSvg, RingSvg, writeProject } from './helpers.ts';

const RendererConfig: IconConfigV1 = {
  schemaVersion: 1,
  recipe: {
    name: 'Orbit',
    background: { hue: 210 },
    layers: [
      {
        name: 'Glyph',
        src: 'glyph.svg',
        layout: { scale: 60 },
        liquidGlass: { refraction: { enabled: true }, blur: { enabled: true, value: 60 } },
      },
      { name: 'Ring', src: 'ring.svg' },
    ],
  },
  targets: {
    ios: { enclosure: 'squircle' },
    android: { enclosure: 'square' },
    pwa: { enclosure: 'transparent' },
  },
};

let session: RendererSession;
let resolved: ResolvedRecipe;

beforeAll(async () => {
  const dir = await writeProject({
    'icon.json': JSON.stringify(RendererConfig),
    'glyph.svg': GlyphSvg,
    'ring.svg': RingSvg,
  });
  resolved = await Effect.runPromise(loadAndResolveRecipe(path.join(dir, 'icon.json')));
  session = createRendererSession(SharpImageEngine);
});

async function render(target: 'ios' | 'android' | 'pwa', size = 128, appearance?: AppearanceMode) {
  return Effect.runPromise(
    session.renderVariant(deriveRenderVariant(resolved, { target, size, ...(appearance && { appearance }) })),
  );
}

function rasterizeSvg(svg: string | Uint8Array) {
  return sharp(Buffer.from(svg)).resize(128).png().toBuffer();
}

type RgbaPixel = readonly [number, number, number, number];

/** Reads the RGBA pixel at (x, y). */
async function pixelAt(
  png: Uint8Array,
  x: number,
  y: number,
): Promise<{ width: number; height: number; rgba: RgbaPixel }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * 4;
  return {
    width: info.width,
    height: info.height,
    rgba: [data[offset] ?? 0, data[offset + 1] ?? 0, data[offset + 2] ?? 0, data[offset + 3] ?? 0],
  };
}

describe('createRendererSession', { timeout: 30_000 }, () => {
  it('rotates around the source center in PNG, vector favicon, Mono and native Apple outputs', async () => {
    const source = {
      $version: 1,
      variants: { themed: { name: 'Themed', type: 'monochrome', layers: { mark: { rotation: -90 } } } },
      background: { fill: 'transparent' },
      layers: [
        {
          type: 'path',
          name: 'Mark',
          d: 'M448 160 H576 V352 H448Z',
          rotation: 90,
          id: 'mark',
          effects: { glass: false },
        },
      ],
      targets: { web: {}, android: { monochrome: 'themed' } },
    };
    const recipe = await Effect.runPromise(resolveRecipeFromMemory(source, new Map()));
    const image = await Effect.runPromise(
      session.renderVariant(deriveRenderVariant(recipe, { target: 'web', size: 128 })),
    );
    const bundle = await Effect.runPromise(session.exportAppleIcon(recipe, 'ios'));
    const favicon = composeVectorFavicon(recipe).svg;
    const mono = deriveMonochromeSvg(recipe).svg;
    const icon = bundle.files['Assets/Mark.svg'];
    if (!mono || !icon) {
      throw new Error('Missing rotated artwork');
    }
    for (const png of [image.png, await rasterizeSvg(favicon), await rasterizeSvg(icon)]) {
      expect((await pixelAt(png, 96, 64)).rgba[3]).toBe(255);
      expect((await pixelAt(png, 64, 32)).rgba[3]).toBe(0);
    }
    const android = await rasterizeSvg(mono);
    expect((await pixelAt(android, 32, 64)).rgba[3]).toBe(255);
    expect((await pixelAt(android, 96, 64)).rgba[3]).toBe(0);
  });

  it('rotates bitmap layers separately inside Apple bundles', async () => {
    const stripe = await sharp({ create: { width: 64, height: 16, channels: 4, background: '#ffffff' } })
      .png()
      .toBuffer();
    const recipe = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          layers: [{ type: 'image', name: 'Stripe', src: 'stripe.png', rotation: 90, scale: 50 }],
        },
        new Map([['stripe.png', stripe]]),
      ),
    );
    const bundle = await Effect.runPromise(session.exportAppleIcon(recipe, 'ios'));
    const png = bundle.files['Assets/Stripe.png'];
    if (!png) {
      throw new Error('Missing rotated bitmap');
    }
    expect(bundle.iconJson.groups[0]?.layers[0]?.position.scale).toBe(0.5);
    expect((await pixelAt(png, 512, 200)).rgba[3]).toBe(255);
    expect((await pixelAt(png, 200, 512)).rgba[3]).toBe(0);
  });

  it('leaves transparent corners outside the squircle', async () => {
    const image = await render('ios');

    expect(await pixelAt(image.png, 0, 0)).toMatchObject({ width: 128, height: 128, rgba: [0, 0, 0, 0] });
    expect((await pixelAt(image.png, 64, 64)).rgba[3]).toBe(255);
  });

  it('fills the corners for square targets', async () => {
    const image = await render('android');

    expect((await pixelAt(image.png, 0, 0)).rgba[3]).toBe(255);
    expect((await pixelAt(image.png, 127, 127)).rgba[3]).toBe(255);
  });

  it('keeps only the foreground for transparent targets', async () => {
    const image = await render('pwa');

    expect((await pixelAt(image.png, 0, 0)).rgba[3]).toBe(0);
    expect((await pixelAt(image.png, 64, 64)).rgba[3]).toBeGreaterThan(0);
  });

  it('renders dark, clear, and clearDark appearances cleanly', async () => {
    const [light, dark, clear, clearDark] = await Promise.all([
      render('ios', 96, 'default'),
      render('ios', 96, 'dark'),
      render('ios', 96, 'clear'),
      render('ios', 96, 'clearDark'),
    ]);

    const lightBg = (await pixelAt(light.png, 20, 20)).rgba;
    const darkBg = (await pixelAt(dark.png, 20, 20)).rgba;
    const clearBg = (await pixelAt(clear.png, 20, 20)).rgba;
    const clearDarkBg = (await pixelAt(clearDark.png, 20, 20)).rgba;

    // Dark mode uses the dark system plate, noticeably darker than the bright hue-210 light plate.
    expect(darkBg[0] + darkBg[1] + darkBg[2]).toBeLessThan(lightBg[0] + lightBg[1] + lightBg[2]);
    // Clear modes render monochrome neutral gray plates, with clearDark darker than clear.
    expect(Math.abs(clearBg[0] - clearBg[2])).toBeLessThanOrEqual(2);
    expect(Math.abs(clearDarkBg[0] - clearDarkBg[2])).toBeLessThanOrEqual(2);
    expect(clearDarkBg[0]).toBeLessThan(clearBg[0]);
  });

  it('preserves light artwork in Dark when the background is an SVG', async () => {
    const config: IconConfigV1 = {
      schemaVersion: 1,
      recipe: {
        background: { colors: ['#16A085', '#16A085'] },
        layers: [{ src: 'mark.svg', liquidGlass: { enabled: false } }],
      },
    };
    const files = new Map([
      ['mark.svg', '<svg viewBox="0 0 1024 1024"><circle cx="512" cy="512" r="192" fill="#ffffff"/></svg>'],
      ['plate.svg', '<svg viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#16a085"/></svg>'],
    ]);
    const dark = async (config: IconConfigV1) => {
      const recipe = await Effect.runPromise(resolveRecipeFromMemory(JSON.stringify(config), files));
      const variant = deriveRenderVariant(recipe, { target: 'ios', size: 96, enclosure: 'square', appearance: 'dark' });
      return Effect.runPromise(session.renderVariant(variant));
    };
    const generated = await dark(config);
    const supplied = await dark({ ...config, assets: { background: 'plate.svg' } });

    expect((await pixelAt(generated.png, 48, 48)).rgba).toEqual([22, 160, 133, 255]);
    expect((await pixelAt(supplied.png, 48, 48)).rgba).toEqual([255, 255, 255, 255]);
    expect((await pixelAt(supplied.png, 12, 12)).rgba).toEqual([22, 160, 133, 255]);
  });

  it('reuses identical variants and renders new ones', async () => {
    const fresh = createRendererSession(SharpImageEngine);
    const first = await Effect.runPromise(
      fresh.renderVariant(deriveRenderVariant(resolved, { target: 'ios', size: 96 })),
    );
    const second = await Effect.runPromise(
      fresh.renderVariant(deriveRenderVariant(resolved, { target: 'ios', size: 96 })),
    );
    const resized = await Effect.runPromise(
      fresh.renderVariant(deriveRenderVariant(resolved, { target: 'ios', size: 112 })),
    );

    expect(first.cached).toBe(false);
    expect(second).toMatchObject({ cached: true, png: first.png });
    expect(resized.cached).toBe(false);
  });

  it('exports a vector .icon bundle', async () => {
    const bundle = await Effect.runPromise(session.exportAppleIcon(resolved));

    expect(bundle.name).toBe('Orbit.icon');
    expect(bundle.iconJson).toMatchObject({ groups: expect.any(Array) });
    const assets = Object.keys(bundle.files).filter((name) => name.startsWith('Assets/'));
    expect(assets.length).toBeGreaterThanOrEqual(2);
    expect(assets.every((name) => name.endsWith('.svg'))).toBe(true);
    // The glyph enables refraction, which only Xcode 27's Icon Composer reads.
    expect(bundle.features).toContain('refractivity');
    expect(bundle.xcodeCompatibility).toBe('xcode-27+');
  });

  it('warns when .icon export cannot represent a transparent background or non-default appearance', async () => {
    const dir = await writeProject({
      'icon.json': JSON.stringify({
        schemaVersion: 1,
        recipe: { name: 'Warn', layers: [{ name: 'Glyph', src: 'glyph.svg' }] },
        targets: {
          ios: { background: 'transparent' },
          macos: { appearance: 'dark' },
        },
      } satisfies IconConfigV1),
      'glyph.svg': GlyphSvg,
    });
    const custom = await Effect.runPromise(loadAndResolveRecipe(path.join(dir, 'icon.json')));
    const iosBundle = await Effect.runPromise(session.exportAppleIcon(custom, 'ios'));
    const macosBundle = await Effect.runPromise(session.exportAppleIcon(custom, 'macos'));

    expect(iosBundle.iconJson.fill).toBe('automatic');
    expect(iosBundle.warnings).toContainEqual(expect.stringMatching(/transparent/));
    expect(macosBundle.warnings).toContainEqual(expect.stringMatching(/appearance "dark"/));
  });
});

const DiscSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><circle cx="512" cy="512" r="300" fill="#ffffff"/></svg>`;
const StripesSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#ffcc00"/>${Array.from(
  { length: 16 },
  (_, index) => `<rect x="${index * 64}" width="32" height="1024" fill="#0033aa"/>`,
).join('')}</svg>`;
const StripesLayer: LayerSpec = { name: 'Stripes', src: StripesSvg };

/** A white glass disc over a gradient plate, with `below` drawn under the disc. */
function discRecipe(glass: GlassSpec, below: ReadonlyArray<LayerSpec> = []): NativeRecipe {
  return {
    name: 'Disc',
    background: { colors: ['#ff8800', '#2244ff'] },
    layers: [{ name: 'Disc', src: DiscSvg, layout: { x: 0, y: 0, scale: 100 }, liquidGlass: glass }, ...below],
  };
}

/** Compares two recipes rendered at 256 px: the mean channel difference and the mean luma of each, out of 255. */
async function compareRenders(first: NativeRecipe, second: NativeRecipe) {
  const options = { size: 256, mode: 'default', bare: false } as const;
  const [a, b] = await Promise.all([
    renderIconSurface(first, options, SharpImageEngine),
    renderIconSurface(second, options, SharpImageEngine),
  ]);
  let difference = 0;
  let firstLuma = 0;
  let secondLuma = 0;
  for (let index = 0; index < a.data.length; index += 4) {
    for (let channel = 0; channel < 3; channel++) {
      const left = a.data[index + channel] ?? 0;
      const right = b.data[index + channel] ?? 0;
      difference += Math.abs(left - right);
      firstLuma += left;
      secondLuma += right;
    }
  }
  const scale = 255 / ((a.data.length / 4) * 3);
  return { difference: difference * scale, firstLuma: firstLuma * scale, secondLuma: secondLuma * scale };
}

describe('renderIconSurface', { timeout: 30_000 }, () => {
  it('adds a specular rim when specular is on', async () => {
    const result = await compareRenders(discRecipe({ specular: true }), discRecipe({ specular: false }));

    expect(result.difference).toBeGreaterThan(0.1);
  });

  it('refracts the layers below the glass', async () => {
    const result = await compareRenders(
      discRecipe({ refraction: { enabled: true } }, [StripesLayer]),
      discRecipe({ refraction: { enabled: false } }, [StripesLayer]),
    );

    expect(result.difference).toBeGreaterThan(0.2);
  });

  it('blurs the layers below the glass', async () => {
    const result = await compareRenders(
      discRecipe({ blur: { enabled: true, value: 100 } }, [StripesLayer]),
      discRecipe({ blur: { enabled: false, value: 0 } }, [StripesLayer]),
    );

    expect(result.difference).toBeGreaterThan(1);
  });

  it('darkens the plate under a layer with a shadow', async () => {
    const result = await compareRenders(
      discRecipe({ shadow: { enabled: true, value: 100 } }),
      discRecipe({ shadow: { enabled: false, value: 0 } }),
    );

    expect(result.difference).toBeGreaterThan(0.4);
    expect(result.firstLuma).toBeLessThan(result.secondLuma);
  });

  it('draws every glass layer of a multi-layer recipe', async () => {
    const twoLayers = discRecipe({}, [{ name: 'Ring', src: RingSvg, liquidGlass: { specular: true } }]);
    const withoutRing = await compareRenders(twoLayers, discRecipe({}));
    const withoutDisc = await compareRenders(twoLayers, {
      ...twoLayers,
      layers: [{ name: 'Ring', src: RingSvg, liquidGlass: { specular: true } }],
    });

    expect(withoutRing.difference).toBeGreaterThan(1);
    expect(withoutDisc.difference).toBeGreaterThan(1);
  });

  it('draws flat content when glass is off', async () => {
    const result = await compareRenders(discRecipe({ enabled: true }), discRecipe({ enabled: false }));

    expect(result.difference).toBeGreaterThan(2);
  });
});

describe('Studio material rendering', () => {
  it('clears recycled preview pixels without overwriting the original image', async () => {
    const render = createPreviewRenderer(SharpImageEngine, DefaultRenderer);
    const options = { size: 96, mode: 'default', bare: true, enclosure: 'transparent' } as const;
    const layer = { src: DiscSvg, liquidGlass: { enabled: false } };
    const recipe = (x: number): NativeRecipe => ({
      layers: [{ ...layer, layout: { x, scale: 100 } }],
    });
    const first = await render(recipe(0), options);
    const saved = first.slice();
    for (const x of [-30, 30, 0]) {
      const moved = await render(recipe(x), options);
      const fresh = await createPreviewRenderer({ ...SharpImageEngine }, DefaultRenderer)(recipe(x), options);
      expect(Buffer.from(moved.buffer).equals(Buffer.from(fresh.buffer))).toBe(true);
    }
    expect(first).toEqual(saved);
  });

  it('matches fresh glass pixels when the worker reuses planes across sizes and concurrent edits', async () => {
    const render = createPreviewRenderer(createBrowserImageEngine(), DefaultRenderer);
    const glass = { enabled: true, blur: { enabled: true, value: 55 }, shadow: { enabled: true, value: 60 } };
    const check = async (x: number, size: number) => {
      const recipe = discRecipe(glass, [
        { src: RingSvg, layout: { x, scale: 60 }, liquidGlass: glass },
        { ...StripesLayer, liquidGlass: { enabled: false } },
      ]);
      const options = { size, mode: 'default', bare: false } as const;
      const bytes = await render(recipe, options);
      const fresh = await renderIconSurface(recipe, options, SharpImageEngine);
      expect(Buffer.from(bytes).equals(Buffer.from(surfaceToPixels(fresh).data))).toBe(true);
    };
    await check(-19, 192);
    await check(12, 192);
    await Promise.all([check(11, 257), check(20, 96)]);
    await check(-19, 192);
  });

  it('reuses stationary artwork during glass slider edits in the worker preview', async () => {
    const engine = createBrowserImageEngine();
    let draws = 0;
    const render = createPreviewRenderer(
      {
        ...engine,
        async rasterizeSvg(svg, width, height) {
          if (width === options.size) {
            draws++;
          }
          return engine.rasterizeSvg(svg, width, height);
        },
      },
      DefaultRenderer,
    );
    // Rotation forces a rasterization on every miss, bypassing base image reuse.
    // The standard 448 CSS pixel artboard on a 2× display.
    const options = { size: 896, mode: 'default', bare: true, enclosure: 'transparent' } as const;
    const layer = { src: RingSvg, layout: { rotation: 17 } };
    const recipe = (intensity: number): NativeRecipe => ({
      layers: [
        {
          ...layer,
          liquidGlass: { enabled: true, specular: true, specularIntensity: intensity },
        },
      ],
    });
    const first = await render(recipe(0), options);
    // The sidebar and variant switcher request thumbnails on the same worker.
    await render(recipe(0), { ...options, size: 128 });
    await render(recipe(100), { ...options, size: 64 });
    const second = await render(recipe(100), options);
    expect(draws).toBe(1);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
    const fresh = await renderIconSurface(recipe(100), options, engine);
    expect(Buffer.from(second).equals(Buffer.from(surfaceToPixels(fresh).data))).toBe(true);
  });

  it('keeps returned frames independent while recycling glass and shadow planes', async () => {
    const draw = createIconPreviewRenderer(createBrowserImageEngine());
    const glass = { enabled: true, shadow: { enabled: true, value: 50 } };
    const options = { size: 512, mode: 'default', bare: false } as const;
    const recipe = (x: number) => discRecipe(glass, [{ src: RingSvg, layout: { x, scale: 65 }, liquidGlass: glass }]);
    const first = await draw(recipe(0), options);
    const saved = first.data.slice();
    // Move the lower layer to both sides so stale pixels are visible after eviction.
    for (const x of [-20, 16, -8, 12]) {
      await draw(recipe(x), options);
    }
    await Promise.all(
      [-14, 9].map(async (x) => {
        const frame = await draw(recipe(x), options);
        const fresh = await renderIconSurface(recipe(x), options, SharpImageEngine);
        expect(Buffer.from(frame.data.buffer).equals(Buffer.from(fresh.data.buffer))).toBe(true);
      }),
    );
    expect(Buffer.from(first.data.buffer).equals(Buffer.from(saved.buffer))).toBe(true);
  });

  it('keeps warm browser preview pixels identical to a fresh Node render across material, art and appearance edits', async () => {
    const drawPreview = createIconPreviewRenderer(createBrowserImageEngine());
    const material: GlassSpec = {
      enabled: true,
      refraction: { enabled: true },
      blur: { enabled: true, value: 65 },
      translucency: { enabled: true, value: 60 },
      shadow: { enabled: true, value: 55 },
      specular: 'inside',
    };
    const background = { ...StripesLayer, liquidGlass: { enabled: false } };
    const base = { size: 192, mode: 'default', bare: false } as const;
    const cases = [
      { recipe: discRecipe(material, [background]), options: base },
      { recipe: discRecipe({ ...material, specularIntensity: 28, aberration: 75 }, [background]), options: base },
      { recipe: discRecipe({ ...material, blur: { enabled: true, value: 20 } }, [background]), options: base },
      { recipe: discRecipe(material, [{ ...background, layout: { x: 13 }, opacity: 66 }]), options: base },
      { recipe: discRecipe(material, [{ type: 'group', layers: [background], opacity: 85 }]), options: base },
      { recipe: discRecipe(material, [background]), options: { ...base, mode: 'dark' as const } },
      { recipe: discRecipe(material, [background]), options: { ...base, mode: 'clear' as const, bare: true } },
    ];
    for (const { recipe, options } of cases) {
      const frame = await drawPreview(recipe, options);
      const fresh = await renderIconSurface(recipe, options, SharpImageEngine);
      expect(Buffer.from(frame.data.buffer).equals(Buffer.from(fresh.data.buffer))).toBe(true);
    }
  });
});

it(
  'reuses the untouched PNG underlay and invalidates it on a paint or background edit',
  { timeout: 30_000 },
  async () => {
    let draws = 0;
    const engine: typeof SharpImageEngine = {
      ...SharpImageEngine,
      rasterizeSvg: async (svg, width, height) => {
        draws++;
        return SharpImageEngine.rasterizeSvg(svg, width, height);
      },
    };
    // Rotation bypasses the base image cache, so each changed underlay requires one draw.
    const bottom = { src: RingSvg, layout: { rotation: 15, scale: 70 }, liquidGlass: { enabled: false } };
    const top = { src: DiscSvg, layout: { rotation: 20, scale: 45 }, liquidGlass: { enabled: false } };
    const options = { size: 96, mode: 'default', bare: true, enclosure: 'transparent' } as const;
    const first = await renderIconPng({ layers: [top, bottom] }, options, engine);
    expect(draws).toBe(2);
    const moved = { ...top, layout: { ...top.layout, x: 25 } };
    const second = await renderIconPng({ layers: [moved, bottom] }, options, engine);
    expect(draws).toBe(3);
    expect(second).not.toEqual(first);
    const changed = { layers: [moved, { ...bottom, opacity: 40 }] };
    const third = await renderIconPng(changed, options, engine);
    expect(draws).toBe(5);
    expect(third).not.toEqual(second);
    expect(third).toEqual(await renderIconPng(changed, options, { ...SharpImageEngine }));
    const withPlate: NativeRecipe = { ...changed, background: { colors: ['#ff0000', '#000000'] } };
    await renderIconPng(withPlate, { ...options, bare: false, enclosure: 'square', flat: true }, engine);
    expect(draws).toBeGreaterThanOrEqual(7);
  },
);

it('shares only the drawing beneath the enclosure when the plate covers every pixel', { timeout: 30_000 }, async () => {
  let draws = 0;
  const engine: typeof SharpImageEngine = {
    ...SharpImageEngine,
    rasterizeSvg: async (svg, w, h) => {
      draws++;
      return SharpImageEngine.rasterizeSvg(svg, w, h);
    },
  };
  const recipe: NativeRecipe = {
    layers: [
      { src: DiscSvg, layout: { rotation: 10, scale: 70 }, liquidGlass: { enabled: false } },
      { src: StripesSvg, layout: { scale: 100 }, liquidGlass: { enabled: false } },
    ],
  };
  const squircle = { size: 128, mode: 'default', bare: false, enclosure: 'squircle' } as const;
  const square = { ...squircle, bare: true, enclosure: 'square' } as const;
  const rounded = await renderIconPng(recipe, squircle, engine);
  const firstDraws = draws;
  const full = await renderIconPng(recipe, square, engine);
  expect(draws).toBe(firstDraws);
  expect(full).not.toEqual(rounded);
  expect(full).toEqual(await renderIconPng(recipe, square, { ...SharpImageEngine }));
  expect(await renderIconPng(recipe, squircle, engine)).toEqual(rounded);

  // A square master with changed foreground can reuse the plate. Its rounded
  // counterpart can then reuse the whole drawing, including the new foreground.
  const moved = {
    ...recipe,
    layers: recipe.layers?.map((layer, index) =>
      index === 0 ? { ...layer, layout: { rotation: 20, scale: 70 } } : layer,
    ),
  };
  await renderIconPng(moved, square, engine);
  const movedDraws = draws;
  expect(movedDraws).toBeGreaterThan(firstDraws);
  const movedRounded = await renderIconPng(moved, squircle, engine);
  expect(draws).toBe(movedDraws);
  expect(movedRounded).toEqual(await renderIconPng(moved, squircle, { ...SharpImageEngine }));

  const translucent = {
    ...recipe,
    layers: recipe.layers?.map((layer, index) => (index === 1 ? { ...layer, opacity: 75 } : layer)),
  };
  await renderIconPng(translucent, squircle, engine);
  const bare = await renderIconPng(translucent, square, engine);
  expect(bare).toEqual(await renderIconPng(translucent, square, { ...SharpImageEngine }));
});

it('masks group shadows in the export workspace without changing sibling pixels', { timeout: 30_000 }, async () => {
  const glass = { enabled: true, shadow: { enabled: true, value: 85 } };
  const recipe: NativeRecipe = {
    layers: [
      {
        type: 'group',
        opacity: 85,
        layers: [
          { src: DiscSvg, layout: { x: 12, scale: 65 }, liquidGlass: glass },
          { src: RingSvg, layout: { x: -15, scale: 90 }, liquidGlass: glass },
          { src: DiscSvg, visible: false },
        ],
      },
    ],
  };
  const options = { size: 1024, mode: 'default', bare: false } as const;
  const original = surfaceToPixels(await renderIconSurface(recipe, options, SharpImageEngine));
  const png = await renderIconPng(recipe, options, { ...SharpImageEngine });
  const pixels = await sharp(png).ensureAlpha().raw().toBuffer();
  expect(pixels.equals(Buffer.from(original.data.buffer))).toBe(true);
});

describe('large Studio previews', () => {
  it('updates glass over an edited underlay without reusing stale pixels', { timeout: 30_000 }, async () => {
    const draw = createIconPreviewRenderer(SharpImageEngine);
    // Two 1520px float layers exceed the preview layer cache budget.
    const options = { size: 1520, mode: 'default', bare: false } as const;
    const underlay = { ...StripesLayer, liquidGlass: { enabled: false } };
    const material: GlassSpec = {
      shadow: { enabled: false },
      translucency: { enabled: true, value: 80 },
      specular: false,
    };
    const original = discRecipe(material, [underlay]);
    await draw(original, options);
    const changedMaterial = { ...material, translucency: { enabled: true, value: 30 } };
    const changedGlass = discRecipe(changedMaterial, [underlay]);
    const first = await draw(changedGlass, options);
    const firstFresh = await renderIconSurface(changedGlass, options, SharpImageEngine);
    expect(Buffer.from(first.data.buffer).equals(Buffer.from(firstFresh.data.buffer))).toBe(true);

    const changedUnderlay = discRecipe(changedMaterial, [{ ...underlay, layout: { x: 15, scale: 90 } }]);
    const second = await draw(changedUnderlay, options);
    const fresh = await renderIconSurface(changedUnderlay, options, SharpImageEngine);
    expect(Buffer.from(second.data.buffer).equals(Buffer.from(first.data.buffer))).toBe(false);
    expect(Buffer.from(second.data.buffer).equals(Buffer.from(fresh.data.buffer))).toBe(true);
  });

  it('preserves the filter halo when skipping transparent source padding', () => {
    const source = createSurface(9, 8);
    source.data.set([0.1, 0.15, 0.2, 0.25], (4 * source.width + 3) * 4);
    const place = { x: -1.75, y: 4.1, width: 23.5, height: 16.3 };
    const bounded = placeSurface(source, 25, 30, place, findSurfaceInk(source));
    const full = placeSurface(source, 25, 30, place);
    expect(bounded.data.some((channel) => channel > 0)).toBe(true);
    expect(bounded.data).toEqual(full.data);
  });
});

/** A 24-point frame with a notched corner and a square hole, stroked 1 point wide on every edge. */
const OutlineSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M8 0H24V24H0V8H8V16H16V8H8Z" fill="none" stroke="#000" stroke-width="1"/></svg>`;
const OutlineSize = 240;
/** At scale 80, the 24 points span 192 of 240 pixels, 8 pixels per point, starting 24 pixels in. */
const OutlineEdges = [24, 88, 152, 216] as const;

function outlineRecipe(layout: { readonly scale: number; readonly rotation?: number }): NativeRecipe {
  return {
    name: 'Outline',
    background: { colors: ['#ffffff', '#ffffff'] },
    layers: [{ name: 'Outline', src: OutlineSvg, layout, liquidGlass: { enabled: false } }],
  };
}

/** Summed alpha across each edge of the outline, read along a line through the hole: 8 for a full stroke. */
function strokeCoverage(surface: { readonly data: Float32Array; readonly width: number }, vertical: boolean) {
  const line = OutlineSize / 2;
  return OutlineEdges.map((edge) => {
    let total = 0;
    for (let offset = -8; offset < 8; offset++) {
      const [x, y] = vertical ? [line, edge + offset] : [edge + offset, line];
      total += surface.data[(y * surface.width + x) * 4 + 3] ?? 0;
    }
    return total;
  });
}

describe('SVG paint overflow', () => {
  const options = { size: OutlineSize, mode: 'default', bare: true, enclosure: 'transparent' } as const;

  it.each([
    { name: 'cached base raster', layout: { scale: 80 }, vertical: false },
    { name: 'rotated raster', layout: { scale: 80, rotation: 90 }, vertical: true },
  ])('draws outside strokes as wide as inside strokes from the $name', async ({ layout, vertical }) => {
    const surface = await renderIconSurface(outlineRecipe(layout), options, SharpImageEngine);
    for (const coverage of strokeCoverage(surface, vertical)) {
      expect(coverage).toBeCloseTo(8, 0);
    }
  });

  it('matches a fresh render in warm previews', async () => {
    const draw = createIconPreviewRenderer(SharpImageEngine);
    for (const layout of [{ scale: 80 }, { scale: 60 }, { scale: 80, rotation: 90 }, { scale: 80 }]) {
      const recipe = outlineRecipe(layout);
      const frame = await draw(recipe, options);
      const fresh = await renderIconSurface(recipe, options, SharpImageEngine);
      expect(Buffer.from(frame.data.buffer).equals(Buffer.from(fresh.data.buffer))).toBe(true);
    }
  });
});

it('shares a solid backdrop across enclosures only when the explicit plate matches', async () => {
  let draws = 0;
  const engine: typeof SharpImageEngine = {
    ...SharpImageEngine,
    rasterizeSvg: async (svg, w, h) => {
      if (svg.includes('rotate(10 ')) {
        draws++;
      }
      return SharpImageEngine.rasterizeSvg(svg, w, h);
    },
  };
  const top = { src: DiscSvg, layout: { rotation: 10, scale: 70 }, liquidGlass: { enabled: false } };
  const implicit: NativeRecipe = { background: { colors: ['#ff8800', '#ff8800'] }, layers: [top] };
  const explicit = (color: string): NativeRecipe => ({
    ...implicit,
    layers: [
      top,
      {
        src: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="${color}"/></svg>`,
        liquidGlass: { enabled: false },
        layout: { scale: 100 },
      },
    ],
  });
  const rounded = { size: 64, mode: 'default', bare: false, enclosure: 'squircle' } as const;
  const square = { ...rounded, bare: true, enclosure: 'square' } as const;
  await renderIconPng(implicit, rounded, engine);
  expect(draws).toBe(1);
  const matching = await renderIconPng(explicit('#ff8800'), square, engine);
  expect(draws).toBe(1);
  expect(matching).toEqual(await renderIconPng(explicit('#ff8800'), square, { ...SharpImageEngine }));
  const changed = await renderIconPng(explicit('#ff8700'), square, engine);
  expect(draws).toBe(2);
  expect(changed).not.toEqual(matching);
});

it('isolates in-place glass buffers across overlapping exports and later reuse', { timeout: 30_000 }, async () => {
  const engine = { ...SharpImageEngine };
  const options = { size: 128, mode: 'default', bare: false, enclosure: 'squircle' } as const;
  const glass = {
    refraction: { enabled: true },
    blur: { enabled: true, value: 36 },
    shadow: { enabled: true, value: 55 },
  };
  const first = discRecipe(glass, [{ ...StripesLayer, liquidGlass: { enabled: false } }]);
  const second = discRecipe({ ...glass, specular: 'inside' });
  // A normal surface keeps the original artwork separate from the shaded output.
  const expected = async (recipe: NativeRecipe) => {
    const frame = await renderIconSurface(recipe, { ...options, size: 1024 }, engine);
    return engine.encodeRender(surfaceToPixels(frame), options.size);
  };
  const referenceA = await expected(first);
  const referenceB = await expected(second);
  const draw = (recipe: NativeRecipe) => renderIconPng(recipe, options, engine);
  await draw(second);
  const [a, b] = await Promise.all([draw(first), draw(second)]);
  expect(a).toEqual(referenceA);
  expect(b).toEqual(referenceB);
  expect(await draw(first)).toEqual(referenceA);
});
