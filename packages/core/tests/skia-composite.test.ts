import { beforeAll, expect, it } from 'vite-plus/test';

import { createSurface } from '#renderer/pixel-buffer';
import type { Surface } from '#renderer/pixel-buffer';
import { loadSkia } from '#renderer/skia';
import { composite, fillLinearGradient, fillSolid } from '#renderer/skia-composite';

beforeAll(async () => {
  await loadSkia();
});

function pixel(surface: Surface, x: number, y: number) {
  const index = (y * surface.width + x) * 4;
  return [...surface.data.subarray(index, index + 4)];
}

it('replaces existing paint and interpolates premultiplied sRGB at translated pixel centers', () => {
  const target = createSurface(7, 3);
  fillSolid(target, '#ffff00');
  fillLinearGradient(
    target,
    {
      type: 'gradient',
      angle: 90,
      stops: [
        { offset: 1, color: '#0000ff00' },
        { offset: 0, color: '#ff0000' },
        { offset: 0.5, color: '#ff0000' },
        { offset: 0.5, color: '#00ff00' },
      ],
    },
    { x: 0.5, y: 0, width: 4, height: 1 },
  );
  expect(pixel(target, 1, 0)).toEqual([1, 0, 0, 1]);
  expect(pixel(target, 2, 0)).toEqual([0, 1, 0, 1]);
  expect(pixel(target, 3, 0)).toEqual([0, 0.5, 0, 0.5]);
  expect(pixel(target, 6, 0)).toEqual([0, 0, 0, 0]);
  expect(pixel(target, 3, 2)).toEqual([0, 0.5, 0, 0.5]);
});

it('preserves float colors and the gradient origin across large raster bands', () => {
  const target = createSurface(511, 514);
  const source = createSurface(511, 514);
  fillSolid(source, '#ff000080');
  fillLinearGradient(
    target,
    {
      type: 'gradient',
      stops: [
        { offset: 0, color: '#000' },
        { offset: 1, color: '#fff' },
      ],
    },
    { x: 0, y: 0, width: 513, height: 513 },
  );
  composite(target, source, 'multiply', 0.12345);
  for (const y of [0, 512, 513]) {
    const value = Math.min(1, (y + 0.5) / 513);
    const mixed = value * (1 - (128 / 255) * 0.12345);
    expect(pixel(target, 510, y)).toEqual([
      expect.closeTo(value, 6),
      expect.closeTo(mixed, 6),
      expect.closeTo(mixed, 6),
      1,
    ]);
  }
});

it('clips narrow source rows, preserves the exterior and saturates additive color and alpha', () => {
  const target = createSurface(4, 3);
  const source = createSurface(4, 3);
  fillSolid(target, '#ff0000');
  source.data.set([1, 0.5, 0, 1], 6 * 4);
  source.data.set([0, 0, 1, 1], 10 * 4);
  composite(target, source, 'plus-lighter', 0.5, { x0: 2, y0: 1, x1: 8, y1: 4 });
  expect(pixel(target, 2, 0)).toEqual([1, 0, 0, 1]);
  expect(pixel(target, 1, 1)).toEqual([1, 0, 0, 1]);
  expect(pixel(target, 2, 1)).toEqual([1, 0.25, 0, 1]);
  expect(pixel(target, 2, 2)).toEqual([1, 0, 0.5, 1]);
});

it('distinguishes destination-in row ranges from narrow masks', () => {
  const target = createSurface(3);
  const source = createSurface(3);
  fillSolid(target, '#fff');
  fillSolid(source, '#000');
  composite(target, source, 'destination-in', 0.5, { x0: 0, y0: 1, x1: 3, y1: 2 });
  expect(pixel(target, 0, 0)).toEqual([1, 1, 1, 1]);
  composite(target, source, 'destination-in', 0.5, { x0: 1, y0: 1, x1: 2, y1: 2 });
  expect(pixel(target, 1, 1)).toEqual([0.25, 0.25, 0.25, 0.25]);
  expect(pixel(target, 0, 0)).toEqual([0, 0, 0, 0]);
  expect(pixel(target, 2, 1)).toEqual([0, 0, 0, 0]);
});

it.each(['copy', 'source-in'] as const)('replaces the entire frame at zero opacity with %s', (mode) => {
  const target = createSurface(2);
  fillSolid(target, '#fff');
  composite(target, target, mode, 0, { x0: 1, y0: 0, x1: 2, y1: 1 });
  expect(target.data).toEqual(new Float32Array(16));
});

it('applies both branches of the W3C soft light curve to translucent colors', () => {
  const target = createSurface(1);
  const source = createSurface(1);
  target.data.set([0.05, 0.2, 0.35, 0.5]);
  source.data.set([0.5, 0.45, 0.1, 0.5]);
  composite(target, source, 'soft-light');
  const expected = [expect.closeTo(0.349, 6), expect.closeTo(0.4714911, 6), expect.closeTo(0.3685, 6), 0.75];
  expect(pixel(target, 0, 0)).toEqual(expected);
  // Repeat to verify cached soft-light blender remains valid across calls.
  target.data.set([0.05, 0.2, 0.35, 0.5]);
  composite(target, source, 'soft-light');
  expect(pixel(target, 0, 0)).toEqual(expected);
  // Switching back to a standard blend mode must not leak the soft-light blender or prior alpha.
  target.data.set([1, 0.5, 0.25, 1]);
  source.data.set([0, 1, 0.5, 1]);
  composite(target, source, 'multiply', 0.5);
  expect(pixel(target, 0, 0)).toEqual([expect.closeTo(0.5, 6), expect.closeTo(0.5, 6), expect.closeTo(0.1875, 6), 1]);
});

it('composites strided wide sub-rects without touching exterior pixels', () => {
  const target = createSurface(6, 5);
  const source = createSurface(6, 5);
  fillSolid(target, '#0080ff');
  fillSolid(source, '#ff0000');
  // Width 4 > 6 / 2 triggers the strided direct-surface path.
  composite(target, source, 'normal', 0.5, { x0: 1, y0: 1, x1: 5, y1: 4 });
  const untouched = [0, expect.closeTo(128 / 255, 6), 1, 1];
  const blended = [expect.closeTo(0.5, 6), expect.closeTo((128 / 255) * 0.5, 6), expect.closeTo(0.5, 6), 1];
  for (const [x, y] of [
    [0, 0],
    [0, 2],
    [5, 2],
    [3, 0],
    [3, 4],
  ] as const) {
    expect(pixel(target, x, y)).toEqual(untouched);
  }
  for (const [x, y] of [
    [1, 1],
    [4, 3],
  ] as const) {
    expect(pixel(target, x, y)).toEqual(blended);
  }
});
