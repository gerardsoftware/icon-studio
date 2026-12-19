import {
  SharpImageEngine,
  createRendererSession,
  deriveRenderVariant,
  resolveRecipeFromMemory,
} from '@icon-studio/core';
import { createIconPreviewRenderer } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import sharp from 'sharp';
import { describe, expect, it } from 'vite-plus/test';

const preview = createIconPreviewRenderer(SharpImageEngine);
const session = createRendererSession(SharpImageEngine);
const options = { size: 128, bare: true, mode: 'default', enclosure: 'transparent' } as const;
const layer = {
  src: '<svg viewBox="0 0 128 128"><rect x="16" y="16" width="96" height="96" fill="#00FF00"/></svg>',
  layout: { scale: 100 },
  liquidGlass: { enabled: false },
} as const;
const glass = {
  enabled: true,
  specular: 'inside',
  shadow: { enabled: false },
  translucency: { enabled: false },
} as const;
const gradient = {
  type: 'gradient',
  angle: 90,
  stops: [
    { offset: 0, color: '#FF000080' },
    { offset: 1, color: '#0000FF00' },
  ],
} as const;

function sample({ data }: Awaited<ReturnType<typeof preview>>, x = 64, y = 64) {
  const offset = (y * options.size + x) * 4;
  return [...data.subarray(offset, offset + 4)].map((value) => Math.round(value * 255));
}

describe('Color opacity', () => {
  it('multiplies paint, source and layer alpha independently', async () => {
    const source = { ...layer, src: layer.src.replace('<rect ', '<rect opacity="0.5" '), opacity: 50 };
    const frame = await preview({ layers: [{ ...source, fill: { type: 'solid', color: '#FF000080' } }] }, options);
    expect(sample(frame)).toEqual([32, 0, 0, 32]);
    expect(sample(frame, 4)).toEqual([0, 0, 0, 0]);
  });

  it('interpolates premultiplied gradient colors without leaking the original paint', async () => {
    const frame = await preview({ layers: [{ ...layer, fill: gradient }] }, options);
    expect(sample(frame, 32)).toEqual([96, 0, 0, 96]);
    expect(sample(frame, 96)).toEqual([32, 0, 0, 32]);
  });

  it('preserves the plate opacity at the lit rim and under glass', async () => {
    const background = { colors: ['#0000FF80', '#0000FF80'] } as const;
    const settings = { ...options, bare: false, enclosure: 'squircle' } as const;
    const frame = await preview(
      {
        background,
        layers: [{ ...layer, liquidGlass: glass, fill: { type: 'solid', color: '#FF000080' }, opacity: 50 }],
      },
      settings,
    );
    expect(sample(frame, 64, 1)[3]).toBe(128);
    expect(sample(frame)).toEqual([64, 0, 96, 160]);
  });

  it('keeps glass highlights on the silhouette below half opacity', async () => {
    const frame = await preview(
      {
        layers: [{ ...layer, liquidGlass: glass, fill: { type: 'solid', color: '#00000040' } }],
      },
      options,
    );
    expect(sample(frame)).toEqual([0, 0, 0, 64]);
    expect(sample(frame, 64, 16)[0]).toBeGreaterThan(0);
  });

  it('keeps the lowest nonzero opacity and clears the cached render at zero', async () => {
    const cachedPreview = createIconPreviewRenderer(SharpImageEngine);
    const render = (color: string) =>
      cachedPreview(
        { layers: [{ ...layer, liquidGlass: { ...glass, specular: false }, fill: { type: 'solid', color } }] },
        options,
      );
    expect(sample(await render('#FF000001'))).toEqual([1, 0, 0, 1]);
    expect(sample(await render('#FF000000'))).toEqual([0, 0, 0, 0]);
  });

  it(
    'renders the same gradient alpha on a full-bleed plate and a squircle in production PNGs',
    { timeout: 30_000 },
    async () => {
      const recipe = await Effect.runPromise(
        resolveRecipeFromMemory(
          {
            $version: 1,
            background: {
              fill: {
                ...gradient,
                stops: [
                  { offset: 0, color: '#0000FF40' },
                  { offset: 1, color: '#0000FFC0' },
                ],
              },
            },
            layers: [
              {
                type: 'rectangle',
                width: 512,
                height: 512,
                opacity: 50,
                fill: '#FF000080',
                effects: { glass: { shadow: false, translucency: false } },
              },
            ],
          },
          new Map(),
        ),
      );
      for (const enclosure of ['square', 'squircle'] as const) {
        const variant = deriveRenderVariant(recipe, { target: 'web', size: options.size, enclosure });
        const { png } = await Effect.runPromise(session.renderVariant(variant));
        const rgba = await sharp(png).ensureAlpha().raw().toBuffer();
        const center = (64 * options.size + 64) * 4;
        expect(rgba[center]).toBeCloseTo(102, -1);
        expect(rgba[center + 2]).toBeCloseTo(153, -1);
        expect(rgba[center + 3]).toBeCloseTo(160, -1);
        expect(rgba[center - 48 * 4 + 3]).toBeCloseTo(80, -1);
      }
    },
  );

  it('writes editable Apple gradient alpha independently of the layer opacity', async () => {
    const recipe = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          layers: [{ type: 'rectangle', width: 400, height: 400, fill: gradient, opacity: 50 }],
        },
        new Map(),
      ),
    );
    const bundle = await Effect.runPromise(session.exportAppleIcon(recipe, 'ios'));
    expect(bundle.iconJson.groups[0]?.opacity).toBe(0.5);
    expect(bundle.iconJson.groups[0]?.layers[0]?.fill).toMatchObject({
      'linear-gradient': [expect.stringMatching(/,0\.50196$/), expect.stringMatching(/,0\.00000$/)],
    });
  });

  it('keeps straight color and masks baked Apple gradients with bitmap transparency', async () => {
    const image = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 0.5 } },
    })
      .png()
      .toBuffer();
    const fill = { ...gradient, stops: [{ offset: 0.75, color: '#FF000080' }, ...gradient.stops] };
    const recipe = await Effect.runPromise(
      resolveRecipeFromMemory(
        { $version: 1, layers: [{ type: 'image', name: 'Badge', src: 'badge.png', fill }] },
        new Map([['badge.png', image]]),
      ),
    );
    const bundle = await Effect.runPromise(session.exportAppleIcon(recipe, 'ios'));
    const badge = bundle.files['Assets/Badge.png'];
    if (!badge) {
      throw new Error('Missing Apple bitmap');
    }
    const data = await sharp(badge).extract({ left: 512, top: 512, width: 1, height: 1 }).raw().toBuffer();
    expect([...data]).toEqual([255, 0, 0, 64]);
  });
});
