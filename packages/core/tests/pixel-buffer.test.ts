import { expect, it } from 'vite-plus/test';

import {
  blurPlanes,
  buildSdfFieldRect,
  buildSignedDistances,
  createSurface,
  findSurfaceInk,
  placeAlphaFromSurface,
  placeAlphaToSurface,
  placeSurface,
  surfaceFromPixels,
  surfaceToPixels,
} from '#renderer/pixel-buffer';

it('resets normals and distances when a detached contour plane is reused', () => {
  const rect = { x0: 0, y0: 0, x1: 8, y1: 8 };
  const first = buildSdfFieldRect(new Float32Array(64).fill(1, 0, 32), 8, 8, rect, 4);
  expect(first.normalY.some((value) => value !== 0)).toBe(true);
  const empty = new Float32Array(64);
  const reused = buildSdfFieldRect(empty, 8, 8, rect, 3, 1, first);
  expect(reused.normalY).toBe(first.normalY);
  expect(reused.distance).toBe(first.distance);
  expect(reused).toEqual(buildSdfFieldRect(empty, 8, 8, rect, 3));
  const resized = buildSdfFieldRect(empty, 4, 4, { ...rect, x1: 4, y1: 4 }, 3, 1, reused);
  expect(resized.distance).toHaveLength(16);
});

it('clamps signed distances around a cropped contour with a fractional reach', () => {
  const width = 15;
  const height = 9;
  const mask = Float32Array.from({ length: width * height }, (_, index) => {
    const x = index % width;
    const y = Math.floor(index / width);
    return Number(x >= 4 && x < 10 && y >= 2 && y < 7);
  });
  const distances = buildSignedDistances(mask, width, height, { x0: 2, x1: 14, y0: 1, y1: 8 }, 1.75);
  // The horizontal and vertical center lines cross the rectangle at half-texel offsets.
  expect([...distances.subarray(4 * width, 5 * width)]).toEqual([
    -1.75, -1.75, -1.5, -0.5, 0.5, 1.5, 1.75, 1.75, 1.5, 0.5, -0.5, -1.5, -1.75, -1.75, -1.75,
  ]);
  expect(Array.from({ length: height }, (_, y) => distances[y * width + 7])).toEqual([
    -1.75, -0.5, 0.5, 1.5, 1.75, 1.5, 0.5, -0.5, -1.75,
  ]);
});

it.each([2.56, 4.95])(
  'blurs cropped solid runs and their ends identically in single and RGBA planes at sigma %d',
  (sigma) => {
    const width = 85;
    const rect = { x0: 2, x1: 84, y0: 1, y1: 6 };
    const mask = Float32Array.from({ length: width * 7 }, (_, i) => (i % width < 45 ? 1 : 0.75));
    const rgba = Float32Array.from({ length: mask.length * 4 }, (_, i) => mask[i >> 2] ?? 0);
    blurPlanes(mask, width, 1, sigma, rect);
    blurPlanes(rgba, width, 4, sigma, rect);
    expect(mask).toEqual(rgba.filter((_, i) => i % 4 === 3));
  },
);

it('keeps all four channels independent across the horizontal and vertical box blurs', () => {
  const width = 41;
  const rect = { x0: 3, y0: 4, x1: 40, y1: 31 };
  const rgba = Float32Array.from({ length: width * 35 * 4 }, (_, i) => ((i * 73) % 251) / 251);
  const channels = [0, 1, 2, 3].map((channel) => rgba.filter((_, i) => i % 4 === channel));
  blurPlanes(rgba, width, 4, 7, rect);
  for (const [channel, plane] of channels.entries()) {
    blurPlanes(plane, width, 1, 7, rect);
    expect(rgba.filter((_, i) => i % 4 === channel)).toEqual(plane);
  }
});

it('preserves the cropped halo and individual channels on a one-pixel Gaussian pass', () => {
  const pixels = Float32Array.from({ length: 36 }, (_, i) => i + 1);
  const before = pixels.slice();
  const sigma = 3;
  let sum = 0;
  for (let i = -9; i <= 9; i++) {
    sum += Math.exp(-(i * i) / (2 * sigma * sigma));
  }
  const weight = Math.fround(1 / sum);
  blurPlanes(pixels, 3, 4, sigma, { x0: 1, y0: 1, x1: 2, y1: 2 });
  expect(pixels).toEqual(before.map((value, i) => (i >= 16 && i < 20 ? Math.fround(value * weight) * weight : value)));
});

it('reuses SDF scratch storage cleanly across shrinking rects, border contours and scaling', () => {
  const large = Float32Array.from({ length: 16 * 16 }, (_, i) => {
    const x = i % 16;
    const y = Math.floor(i / 16);
    return Number(x >= 2 && x < 14 && y >= 2 && y < 14);
  });
  buildSdfFieldRect(large, 16, 16, { x0: 0, y0: 0, x1: 16, y1: 16 }, 5);

  // A smaller empty mask must not see stale seeds from the previous larger call.
  const empty = new Float32Array(8 * 8);
  const emptyField = buildSdfFieldRect(empty, 8, 8, { x0: 1, y0: 1, x1: 7, y1: 7 }, 4, 2);
  expect(emptyField.distance.every((v) => v === -8)).toBe(true);
  expect(emptyField.normalX.every((v) => v === 0)).toBe(true);
  expect(emptyField.normalY.every((v) => v === 0)).toBe(true);

  // Border-touching mask exercises the edge paths in findSeedsRect and normal gradients.
  const borderMask = Float32Array.from({ length: 8 * 8 }, (_, i) => Number(i % 8 < 4));
  const field = buildSdfFieldRect(borderMask, 8, 8, { x0: 0, y0: 0, x1: 8, y1: 8 }, 4, 2);
  expect(field.distance[3 * 8 + 3]).toBeCloseTo(1, 5);
  expect(field.distance[3 * 8 + 4]).toBeCloseTo(-1, 5);
  expect(field.normalX[3 * 8 + 3]).toBeCloseTo(1, 5);
  expect(field.normalY[3 * 8 + 3]).toBeCloseTo(0, 5);
});

it('places surfaces identically across aligned copy, vertical blend and general bilinear paths', () => {
  const source = createSurface(4, 4);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const idx = (y * 4 + x) * 4;
      source.data[idx] = (x + 1) / 4;
      source.data[idx + 1] = (y + 1) / 4;
      source.data[idx + 2] = 0.5;
      source.data[idx + 3] = 1;
    }
  }
  const copied = placeSurface(source, 6, 6, { x: 1, y: 2, width: 4, height: 4 });
  expect([...copied.data.subarray((2 * 6 + 1) * 4, (2 * 6 + 2) * 4)]).toEqual([0.25, 0.25, 0.5, 1]);
  expect([...copied.data.subarray((0 * 6 + 0) * 4, (0 * 6 + 1) * 4)]).toEqual([0, 0, 0, 0]);

  const vShifted = placeSurface(source, 6, 6, { x: 1, y: 1.5, width: 4, height: 4 });
  // At y = 2: sy = (2.5 - 1.5) * 1 - 0.5 = 0.5 -> midpoint between row 0 (0.25) and row 1 (0.5).
  expect(vShifted.data[(2 * 6 + 1) * 4 + 1]).toBeCloseTo(0.375, 6);

  const down2x = placeAlphaFromSurface(source, 5, 5, { x: 1.5, y: 1.5, width: 2, height: 2 });
  // Half-integer origin exercises both 1px border sampling (0.25/0.5) and full 2x2 interior averaging (1.0).
  expect(down2x[1 * 5 + 1]).toBeCloseTo(0.25, 6);
  expect(down2x[2 * 5 + 2]).toBeCloseTo(1, 6);
  expect(down2x[3 * 5 + 3]).toBeCloseTo(0.25, 6);

  const placed = placeAlphaToSurface(
    down2x,
    5,
    5,
    5,
    { x: 0, y: 0, width: 5, height: 5 },
    { x0: 1, y0: 1, x1: 4, y1: 4 },
  );
  expect(placed.surface.data[(2 * 5 + 2) * 4 + 3]).toBeCloseTo(1, 6);
  expect(placed.surface.data[(2 * 5 + 2) * 4]).toBe(0);
});

it('round-trips pixels and locates tight ink bounds across opaque, translucent and clamped values', () => {
  const surface = createSurface(5, 4);
  // Translucent pixel at (1, 1), overbright opaque pixel at (3, 2), and transparent pixel at (0, 0).
  surface.data.set([0.25, 0.5, 0.125, 0.5], (1 * 5 + 1) * 4);
  surface.data.set([1.2, -0.1, 0.5, 1.5], (2 * 5 + 3) * 4);
  expect(findSurfaceInk(surface)).toEqual({ x0: 1, y0: 1, x1: 4, y1: 3 });

  const pixels = surfaceToPixels(surface);
  expect([...pixels.data.subarray((1 * 5 + 1) * 4, (1 * 5 + 2) * 4)]).toEqual([128, 255, 64, 128]);
  expect([...pixels.data.subarray((2 * 5 + 3) * 4, (2 * 5 + 4) * 4)]).toEqual([255, 0, 128, 255]);
  expect([...pixels.data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);

  const roundTrip = surfaceFromPixels(pixels);
  expect(roundTrip.data[(2 * 5 + 3) * 4]).toBe(1);
  expect(roundTrip.data[(2 * 5 + 3) * 4 + 3]).toBe(1);
  expect(findSurfaceInk(createSurface(4, 4))).toEqual({ x0: 0, y0: 0, x1: 0, y1: 0 });
});
