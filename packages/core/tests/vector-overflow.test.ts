import { composeVectorFavicon, exportAppleIconBundle, resolveRecipeFromMemory } from '@icon-studio/core';
import { Effect } from 'effect';
import sharp from 'sharp';
import { expect, it } from 'vite-plus/test';

it('keeps both halves of a centered stroke in vector exports without moving the path', async () => {
  const recipe = await Effect.runPromise(
    resolveRecipeFromMemory(
      {
        $version: 1,
        background: { fill: 'transparent' },
        layers: [
          {
            name: 'Mark',
            type: 'path',
            viewBox: [0, 0, 24, 24],
            d: 'M8 0H24V24H0V8H8V16H16V8H8Z',
            paint: { fill: '#202020', stroke: '#eeeeee', 'stroke-width': '1' },
            scale: 50,
            effects: { glass: false },
          },
        ],
      },
      new Map(),
    ),
  );
  // At 50% of 480px each unit spans 10px. The outer edge is centered at 120.
  const { svg } = composeVectorFavicon(recipe, 480);
  const row = await sharp(Buffer.from(svg))
    .ensureAlpha()
    .extract({ left: 0, top: 240, width: 480, height: 1 })
    .raw()
    .toBuffer();
  const pixel = (x: number) => [...row.subarray(x * 4, x * 4 + 4)];
  expect(pixel(114)[3]).toBe(0);
  for (const x of [115, 124, 195, 204, 275, 284, 355, 364]) {
    expect(pixel(x), String(x)).toEqual([238, 238, 238, 255]);
  }
  expect(pixel(125)).toEqual([32, 32, 32, 255]);
  expect(pixel(365)[3]).toBe(0);
  const bundle = exportAppleIconBundle(recipe);
  const image = bundle.files['Assets/Mark.svg'];
  expect(image).toBeDefined();
  // Apple places each asset at its intrinsic size times the layer scale in a 1024-point canvas.
  const scale = bundle.iconJson.groups[0]?.layers[0]?.position?.scale;
  expect(scale).toBe(0.5);
  const artwork = sharp(Buffer.from(image ?? []));
  const { width } = await artwork.metadata();
  const size = Math.round((width * 0.5 * 480) / 1024);
  const pixels = await artwork.resize(size).ensureAlpha().raw().toBuffer();
  const center = Math.floor(size / 2);
  const edge = pixels.subarray(center * size * 4, (center + 1) * size * 4);
  // The middle of each stroke half must survive the standalone asset's own viewport.
  for (const x of [center - 123, center - 117, center + 117, center + 123]) {
    expect([...edge.subarray(x * 4, (x + 1) * 4)]).toEqual([238, 238, 238, 255]);
  }
});
