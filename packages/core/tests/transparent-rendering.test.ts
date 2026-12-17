import {
  SharpImageEngine,
  composeVectorFavicon,
  createRendererSession,
  deriveRenderVariant,
  resolveRecipeFromMemory,
} from '@icon-studio/core';
import type { IconDocument, ResolvedRecipe, VariantRequest } from '@icon-studio/core';
import { Effect } from 'effect';
import sharp from 'sharp';
import { describe, expect, it } from 'vite-plus/test';

const session = createRendererSession(SharpImageEngine);
const mark = { type: 'rectangle', width: 640, height: 640, paint: { fill: '#FFFFFF' } } as const;
const glass = { glass: { translucency: 75, blur: 40, refraction: 60, shadow: false } } as const;

function resolve(document: IconDocument) {
  return Effect.runPromise(resolveRecipeFromMemory(document, new Map()));
}

async function sample(image: string | Uint8Array) {
  const data = await sharp(Buffer.from(image)).resize(128).ensureAlpha().raw().toBuffer();
  return (x: number, y: number) => [...data.subarray((y * 128 + x) * 4, (y * 128 + x + 1) * 4)];
}

async function raster(source: ResolvedRecipe, options: Omit<VariantRequest, 'size'>) {
  const variant = deriveRenderVariant(source, { size: 128, ...options });
  const image = await Effect.runPromise(session.renderVariant(variant));
  return sample(image.png);
}

describe('Transparent icons and variant paint', { timeout: 30_000 }, () => {
  it('composites a partial variant over Default only for opaque platform slots', async () => {
    const source = await resolve({
      $version: 1,
      variables: { blue: '#0000FF', wash: '#FF000080' },
      background: { fill: '$blue' },
      layers: [],
      variants: { wash: { name: 'Wash', background: { fill: '$wash' } } },
      targets: {
        web: { variant: 'wash' },
        pwa: { standard: 'wash', maskable: 'wash' },
        ios: { variant: 'wash' },
        android: { variant: 'wash' },
      },
    });
    for (const target of ['web', 'pwa'] as const) {
      expect((await raster(source, { target }))(64, 64)).toEqual([255, 0, 0, 128]);
    }
    for (const target of ['android', 'ios', 'pwa'] as const) {
      const pixel = await raster(source, {
        target,
        enclosure: 'square',
        slot: target === 'pwa' ? 'maskable' : undefined,
      });
      expect(pixel(64, 64)).toEqual([128, 0, 127, 255]);
    }
    const svg = composeVectorFavicon(source);
    expect((await sample(svg.svg))(64, 64)).toEqual([255, 0, 0, 128]);
  });

  it('fades through clear without adding black edges to SVG and square PNGs', async () => {
    const source = await resolve({
      $version: 1,
      background: {
        fill: {
          type: 'gradient',
          angle: 90,
          stops: [
            { color: '#FF0000', offset: 0 },
            { color: '#00000000', offset: 0.5 },
            { color: '#0000FF', offset: 1 },
          ],
        },
      },
      layers: [],
      targets: { web: { shape: 'square' } },
    });
    for (const pixel of [await raster(source, { target: 'web' }), await sample(composeVectorFavicon(source).svg)]) {
      expect(pixel(32, 64)[0]).toBeGreaterThanOrEqual(253);
      expect(pixel(32, 64).slice(1, 3)).toEqual([0, 0]);
      expect(pixel(96, 64)[2]).toBeGreaterThanOrEqual(253);
      expect(pixel(96, 64).slice(0, 2)).toEqual([0, 0]);
      expect(pixel(32, 64)[3]).toBeCloseTo(126, -1);
    }
  });

  it('samples visible layers under glass without tint from a hidden plate', async () => {
    const upper = { ...mark, effects: glass };
    const lower = { ...mark, width: 320, fill: '#FF0000', effects: { glass: false } };
    const make = (fill: string) =>
      resolve({
        $version: 1,
        background: { fill },
        layers: [upper, lower],
        variants: { clear: { name: 'Clear', background: { fill: 'transparent' } } },
        targets: { web: { variant: 'clear' } },
      });
    const green = await make('#00FF00');
    const blue = await make('#0000FF');
    const web = { size: 128, target: 'web' } as const;
    expect(deriveRenderVariant(green, web).variantKey).toBe(deriveRenderVariant(blue, web).variantKey);
    for (const pixel of [await raster(green, web), await sample(composeVectorFavicon(green).svg)]) {
      expect(pixel(0, 0)[3]).toBe(0);
      const [red, green, blue, alpha] = pixel(30, 64);
      expect(red).toBeGreaterThan(240);
      // The red layer can blur past its edge. A hidden green or blue plate would split these channels.
      expect(green).toEqual(blue);
      expect(green).toBeGreaterThan(230);
      expect(alpha).toBeLessThan(255);
      const [r, g, , a] = pixel(64, 64);
      expect(r).toBeGreaterThan(240);
      expect(g).toBeLessThan(210);
      expect(a).toBe(255);
    }
  });

  it('uses the fallback for full-bleed assets and native Apple documents', async () => {
    const source = await resolve({
      $version: 1,
      background: { fill: 'transparent', fallback: '#0080FF' },
      layers: [mark],
      targets: {
        pwa: {},
        android: {},
        ios: {},
        macos: {},
        windows: { variant: 'red' },
      },
      variants: { red: { name: 'Red', background: { fill: '#FF0000' } } },
    });
    for (const target of ['pwa', 'macos'] as const) {
      const pixel = await raster(source, { target });
      expect(pixel(14, 64)[3]).toBe(0);
    }
    for (const target of ['pwa', 'android', 'ios'] as const) {
      const pixel = await raster(source, { target, enclosure: 'square' });
      expect(pixel(0, 0)).toEqual([0, 128, 255, 255]);
    }
    expect((await raster(source, { target: 'windows' }))(14, 64)).toEqual([255, 0, 0, 255]);
    const native = await Effect.runPromise(session.exportAppleIcon(source, 'macos'));
    expect(native.iconJson.fill).not.toBe('automatic');
  });

  it('restores the original asset element and shape paint through fills and styles', async () => {
    const source = await resolve({
      $version: 1,
      assets: {
        logo: {
          svg: '<svg viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#FF00FF"/><rect id="left" width="512" height="1024" fill="#FF0000"/></svg>',
        },
      },
      layers: [
        {
          type: 'group',
          sharedGlass: true,
          layers: [
            { type: 'vector', id: 'left', asset: 'logo', element: 'left', styles: { 0: '#FFFF00' }, fill: '#00FFFF' },
            {
              ...mark,
              id: 'right',
              center: [750, 512],
              width: 240,
              paint: { fill: '#00FF00' },
              styles: { 0: '#FF00FF' },
              fill: '#0000FF',
            },
          ],
        },
      ],
      variants: {
        restored: {
          name: 'Original',
          background: { fill: 'transparent' },
          layers: {
            left: { fill: 'original', effects: { glass: false } },
            right: { fill: 'original', effects: { glass: false } },
          },
        },
      },
      targets: { web: { variant: 'restored' } },
    });
    for (const pixel of [await raster(source, { target: 'web' }), await sample(composeVectorFavicon(source).svg)]) {
      expect(pixel(20, 64)).toEqual([255, 0, 0, 255]);
      expect(pixel(90, 64)).toEqual([0, 255, 0, 255]);
      expect(pixel(115, 64)[3]).toBe(0);
    }
  });

  it('uses the same flat variant for a web favicon and the iOS Dark slot', async () => {
    const source = await resolve({
      $version: 1,
      background: { fill: '#FFFF00' },
      layers: [{ ...mark, id: 'logo', effects: glass }],
      variants: {
        ink: {
          name: 'Ink',
          background: { fill: 'transparent' },
          layers: { logo: { fill: '#FF8000', effects: { glass: false } } },
        },
      },
      targets: { web: { variant: 'ink' }, ios: { dark: 'ink' } },
    });
    for (const pixel of [
      await raster(source, { target: 'web' }),
      await raster(source, { target: 'ios', design: 'dark', enclosure: 'transparent' }),
      await sample(composeVectorFavicon(source).svg),
    ]) {
      expect(pixel(64, 90)).toEqual([255, 128, 0, 255]);
      expect(pixel(0, 0)[3]).toBe(0);
    }
  });

  it('clips both plate and artwork to the selected shape with independent render cache entries', async () => {
    const source = await resolve({
      $version: 1,
      background: { fill: '#0000FF' },
      layers: [{ ...mark, width: 1024, height: 1024, effects: { glass: false } }],
      targets: { web: { shape: 'circle' } },
    });
    const square = await raster(source, { target: 'web', enclosure: 'square' });
    expect(square(5, 5)).toEqual([255, 255, 255, 255]);
    for (const pixel of [await raster(source, { target: 'web' }), await sample(composeVectorFavicon(source).svg)]) {
      expect(pixel(5, 5)[3]).toBe(0);
      expect(pixel(64, 5)).toEqual([255, 255, 255, 255]);
    }
  });
});
