import path from 'node:path';

import {
  SharpImageEngine,
  composeVectorFavicon,
  deriveMonochromeSvg,
  createRendererSession,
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
import { createIconPreviewRenderer, resolveRecipeFromMemory } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vite-plus/test';

import { createSurface, findSurfaceInk, placeSurface } from '#renderer/pixel-buffer';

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
  it('keeps warm preview pixels identical to a fresh render across material, art and appearance edits', async () => {
    const drawPreview = createIconPreviewRenderer(SharpImageEngine);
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
