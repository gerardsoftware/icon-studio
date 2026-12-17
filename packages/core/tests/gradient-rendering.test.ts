import { SharpImageEngine, composeVectorFavicon, createRendererSession, deriveRenderVariant } from '@icon-studio/core';
import { createIconPreviewRenderer, resolveRecipeFromMemory } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import sharp from 'sharp';
import { describe, expect, it } from 'vite-plus/test';

const stops = [
  { offset: 0.25, color: '#FF0000' },
  { offset: 0.5, color: '#00FF00' },
  { offset: 0.5, color: '#0000FF' },
  { offset: 0.75, color: '#FFFFFF' },
];
const gradient = { type: 'gradient', angle: 90, stops } as const;
const session = createRendererSession(SharpImageEngine);

async function sample(bytes: Uint8Array | string | undefined) {
  if (!bytes) {
    throw new Error('Missing image');
  }
  const data = await sharp(Buffer.from(bytes)).resize(128).ensureAlpha().raw().toBuffer();
  return (x: number, y: number) => {
    const i = (y * 128 + x) * 4;
    return [...data.subarray(i, i + 4)];
  };
}

describe('Gradient rendering', () => {
  it('keeps angle, padding and coincident stops in the exported background', async () => {
    const recipe = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          background: { fill: gradient },
          layers: [],
          targets: { web: { shape: 'square' } },
        },
        new Map(),
      ),
    );
    const png = await Effect.runPromise(
      session.renderVariant(deriveRenderVariant(recipe, { size: 128, target: 'web' })),
    );
    const bundle = await Effect.runPromise(session.exportAppleIcon(recipe, 'ios'));
    for (const image of [png.png, composeVectorFavicon(recipe).svg, bundle.files['Assets/Background.svg']]) {
      const pixel = await sample(image);
      expect(pixel(16, 100)).toEqual([255, 0, 0, 255]);
      expect(pixel(60, 50)[1]).toBeGreaterThan(210);
      expect(pixel(60, 50)[2]).toBe(0);
      expect(pixel(68, 80)[2]).toBe(255);
      expect(pixel(68, 80)[1]).toBeLessThan(45);
      expect(pixel(110, 35)).toEqual([255, 255, 255, 255]);
    }
  });

  it('uses the translated and scaled layer canvas for both vector and raster paint', async () => {
    const recipe = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          layers: [
            {
              type: 'path',
              d: 'M0 0H1024V1024H0Z',
              name: 'Mark',
              scale: 50,
              x: 12.5,
              fill: { ...gradient, angle: 270 },
              effects: { glass: false },
            },
          ],
          background: { fill: 'transparent' },
        },
        new Map(),
      ),
    );
    const png = await Effect.runPromise(
      session.renderVariant(deriveRenderVariant(recipe, { size: 128, target: 'web' })),
    );
    const bundle = await Effect.runPromise(session.exportAppleIcon(recipe, 'ios'));
    for (const image of [png.png, composeVectorFavicon(recipe).svg]) {
      const pixel = await sample(image);
      expect(pixel(58, 64)).toEqual([255, 255, 255, 255]);
      expect(pixel(77, 64)[2]).toBeGreaterThan(250);
      expect(pixel(83, 64)[2]).toBeLessThan(5);
      expect(pixel(102, 64)).toEqual([255, 0, 0, 255]);
    }
    const asset = await sample(bundle.files['Assets/Mark.svg']);
    expect(asset(24, 64)).toEqual([255, 255, 255, 255]);
    expect(asset(104, 64)).toEqual([255, 0, 0, 255]);
    expect(bundle.iconJson.groups[0]?.layers[0]?.position).toMatchObject({
      scale: 0.5,
      'translation-in-points': [128, 0],
    });
  });

  it('paints additional stops into Apple bitmap assets while retaining source transparency', async () => {
    const bitmap = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.5 } },
    })
      .png()
      .toBuffer();
    const recipe = await Effect.runPromise(
      resolveRecipeFromMemory(
        { $version: 1, layers: [{ type: 'image', name: 'Badge', src: 'badge.png', fill: gradient }] },
        new Map([['badge.png', bitmap]]),
      ),
    );
    const bundle = await Effect.runPromise(session.exportAppleIcon(recipe, 'ios'));
    const pixel = await sample(bundle.files['Assets/Badge.png']);
    expect(pixel(22, 64)[0]).toBeGreaterThan(250);
    expect(pixel(22, 64)[1]).toBe(0);
    expect(pixel(22, 64)[3]).toBe(128);
    expect(pixel(100, 64)[2]).toBeGreaterThan(250);
  });

  it('keeps two-stop gradients editable in the native Apple document', async () => {
    const fill = { ...gradient, angle: 45, stops: [stops[0], stops[3]] };
    const recipe = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          background: { fill },
          layers: [{ type: 'path', d: 'M0 0H1024V1024H0Z', fill }],
        },
        new Map(),
      ),
    );
    const bundle = await Effect.runPromise(session.exportAppleIcon(recipe, 'ios'));
    const orientation = { start: { x: 0.25, y: 0.75 }, stop: { x: 0.75, y: 0.25 } };
    expect(bundle.iconJson.fill).toMatchObject({ orientation });
    expect(bundle.iconJson.groups[0]?.layers[0]?.fill).toMatchObject({ orientation });
  });

  it('invalidates the preview when the angle or an interior stop changes', async () => {
    const render = createIconPreviewRenderer(SharpImageEngine);
    const options = { size: 128, bare: false, mode: 'default' } as const;
    const source = { background: gradient, layers: [] };
    const original = await render(source, options);
    const changed = await render({ ...source, background: { ...gradient, angle: 180 } }, options);
    const edited = await render(
      { ...source, background: { ...gradient, stops: stops.with(1, { offset: 0.5, color: '#000000' }) } },
      options,
    );
    const green = 60 * 4 + 70 * 128 * 4 + 1;
    expect(original.data[green]).toBeGreaterThan(0.8);
    expect(changed.data[green]).toBeLessThan(0.25);
    expect(edited.data[green]).toBeLessThan(0.05);
  });
});
