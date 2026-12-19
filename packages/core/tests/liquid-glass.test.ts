import { expect, it } from 'vite-plus/test';

import type { LiquidGlassParams } from '#renderer/glass-contract';
import { renderLiquidGlass, renderLiquidGlassWithBounds } from '#renderer/liquid-glass';
import { createSurface } from '#renderer/pixel-buffer';
import type { Surface } from '#renderer/pixel-buffer';
import { loadSkia } from '#renderer/skia';

const Size = 101;
const Material: LiquidGlassParams = {
  darkMode: false,
  transparent: true,
  paintAlpha: 0.7,
  blurRadiusPx: 0,
  frostiness: 0.6,
  translucency: 0.8,
  layerBounds: [0.1, 0.14, 0.79, 0.8],
  refractionStrengthPx: -11,
  refractionHeightPx: 13,
  aberration: 0.6,
  lightAngle: 33,
  placement: 'outside',
  lightIntensity: 0.7,
  keyGain: 1,
  fillGain: 0.9,
  darkGain: 0.8,
  shadowAlpha: 0.5,
  overdrawAlpha: 0.2,
};

// A translucent disk over stripes with varying alpha exposes displaced RGB rays,
// the independent green alpha ray and double compositing of the destination.
function scene() {
  const layer = createSurface(Size);
  const background = createSurface(Size);
  const shadow = createSurface(Size);
  for (let y = 0; y < Size; y++) {
    for (let x = 0; x < Size; x++) {
      const i = (y * Size + x) * 4;
      if (Math.hypot(x - 48, y - 53) < 31) {
        layer.data.set([0.21, 0.07, 0.56, 0.7], i);
      }
      const alpha = (x % 7) / 6;
      background.data.set([(alpha * x) / Size, (alpha * y) / Size, alpha * 0.5, alpha], i);
      shadow.data.set([0.05, 0.1, 0.15, 0.3], i);
    }
  }
  return { layer, background, shadow };
}

// Reference pixels from the calibrated Liquid Composer port, before the SkSL migration.
function expectPixel(surface: Surface, x: number, y: number, rgba: Array<number>) {
  const offset = (y * surface.width + x) * 4;
  for (const [channel, value] of rgba.entries()) {
    expect(surface.data[offset + channel]).toBeCloseTo(value, 5);
  }
}

it('keeps the outside darklight and refracted backdrop aligned with the cropped silhouette', async () => {
  const ck = await loadSkia();
  const { layer, background, shadow } = scene();
  const { surface, rect } = renderLiquidGlassWithBounds(layer, background, shadow, Material, true, ck);
  expect(rect.x0).toBeGreaterThan(0);
  expectPixel(surface, 48, 22, [0.075481, 0, 0.092093, 0.284834]);
  expectPixel(surface, 23, 53, [0.126239, 0.041339, 0.391596, 0.463933]);
  expectPixel(surface, rect.x0 - 1, 53, [0, 0, 0, 0]);
});

it('preserves fractional Clear mask channels through half-resolution blur and a later draw', async () => {
  await loadSkia();
  const { layer, background, shadow } = scene();
  const surface = renderLiquidGlass(layer, background, shadow, {
    ...Material,
    placement: 'off',
    blurRadiusPx: 8,
    clearMask: 0.8,
  });
  renderLiquidGlass(layer, background, undefined, Material);
  expectPixel(surface, 23, 53, [0.133178, 0.479618, 0.044226, 0.479618]);
  expectPixel(surface, 48, 53, [0.212198, 0.598652, 0.146957, 0.651568]);
});

it('matches tiled interior, edge, and per-pixel paintAlpha passes consistently across repeated renders', async () => {
  const ck = await loadSkia();
  const large = 193;
  const center = 96;
  const layer = createSurface(large);
  const background = createSurface(large);
  const shadow = createSurface(large);
  const paintAlpha = new Float32Array(large * large);
  for (let y = 0; y < large; y++) {
    for (let x = 0; x < large; x++) {
      const i = (y * large + x) * 4;
      const alpha = 0.5 + 0.5 * (x / large);
      paintAlpha[y * large + x] = alpha;
      if (Math.hypot(x - center, y - center) < 52) {
        layer.data.set([0.3 * alpha, 0.5 * alpha, 0.8 * alpha, alpha], i);
      }
      background.data.set([x / large, y / large, 0.4, 1], i);
      shadow.data.set([0.04, 0.08, 0.12, 0.3], i);
    }
  }
  const opaqueParams: LiquidGlassParams = {
    ...Material,
    transparent: false,
    paintAlpha: 1,
    blurRadiusPx: 10,
    layerBounds: [0.08, 0.08, 0.84, 0.84],
  };
  const first = renderLiquidGlassWithBounds(layer, background, shadow, opaqueParams, true, ck);
  const second = renderLiquidGlassWithBounds(layer, background, shadow, opaqueParams, true, ck);
  expect(second.rect).toEqual(first.rect);
  expect(second.surface.data).toEqual(first.surface.data);
  // Center is deep inside the silhouette (interior tile) and must be opaque.
  const centerIdx = (center * large + center) * 4;
  expect(first.surface.data[centerIdx + 3]).toBeCloseTo(1, 5);
  // The wider blur grid and the cropped field must sample the same edge
  // texels as the original full-field render on both sides of the disk.
  expectPixel(first.surface, 47, center, [0.47567, 0.615481, 0.721909, 1]);
  expectPixel(first.surface, 145, center, [0.492854, 0.573345, 0.731064, 1]);
  // Per-pixel paintAlpha path must also produce valid interior and edge pixels.
  const varied = renderLiquidGlassWithBounds(layer, background, shadow, { ...opaqueParams, paintAlpha }, false, ck);
  expect(varied.surface.data[centerIdx + 3]).toBeGreaterThan(0.7);
  expect(varied.surface.data[centerIdx + 3]).toBeLessThan(1);
});

it('matches shader-evaluated lights when direct samples use the packed directional field', async () => {
  const ck = await loadSkia();
  const { layer, background, shadow } = scene();
  const alpha = new Float32Array(Size * Size).fill(1);
  for (const placement of ['inside', 'outside'] as const) {
    const params = { ...Material, placement, paintAlpha: 1, refractionStrengthPx: 0 };
    const packed = renderLiquidGlassWithBounds(layer, background, shadow, params, false, ck);
    const shader = renderLiquidGlassWithBounds(layer, background, shadow, { ...params, paintAlpha: alpha }, false, ck);
    let maxDifference = 0;
    for (const [i, value] of packed.surface.data.entries()) {
      maxDifference = Math.max(maxDifference, Math.abs(value - (shader.surface.data[i] ?? 0)));
    }
    expect(maxDifference).toBeLessThan(0.000001);
  }
});

it('matches specialized constant-ink, long-light, black-shadow, and unshadowed tiles against general shading', async () => {
  const ck = await loadSkia();
  const side = 160;
  const center = 80;
  const layer = createSurface(side);
  const background = createSurface(side);
  const blackShadow = createSurface(side);
  const rgbaShadow = createSurface(side);
  const onesAlpha = new Float32Array(side * side).fill(1);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const i = (y * side + x) * 4;
      if (Math.hypot(x - center, y - center) < 52) {
        layer.data.set([0.25, 0.55, 0.85, 0.9], i);
      }
      background.data.set([0.15 + (0.7 * x) / side, 0.1 + (0.8 * y) / side, 0.45, 1], i);
      if (y >= center) {
        blackShadow.data.set([0, 0, 0, 0.45], i);
        rgbaShadow.data.set([1e-7, 0, 0, 0.45], i);
      } else {
        rgbaShadow.data.set([1e-7, 0, 0, 0], i);
      }
    }
  }

  const configs: ReadonlyArray<LiquidGlassParams> = [
    {
      ...Material,
      transparent: false,
      paintAlpha: 1,
      blurRadiusPx: 0,
      refractionStrengthPx: 0,
      aberration: 0,
      placement: 'inside',
      layerBounds: [0.06, 0.06, 0.88, 0.88],
    },
    {
      ...Material,
      transparent: false,
      paintAlpha: 1,
      blurRadiusPx: 0,
      refractionStrengthPx: 0,
      aberration: 0,
      placement: 'outside',
      layerBounds: [0.06, 0.06, 0.88, 0.88],
    },
    {
      ...Material,
      transparent: false,
      paintAlpha: 1,
      blurRadiusPx: 12,
      refractionStrengthPx: -18,
      refractionHeightPx: 26,
      aberration: 0,
      placement: 'outside',
      layerBounds: [0.06, 0.06, 0.88, 0.88],
    },
  ];

  for (const params of configs) {
    const fast = renderLiquidGlassWithBounds(layer, background, blackShadow, params, false, ck);
    const general = renderLiquidGlassWithBounds(
      layer,
      background,
      rgbaShadow,
      { ...params, paintAlpha: onesAlpha },
      false,
      ck,
    );
    expect(fast.rect).toEqual(general.rect);
    let maxDifference = 0;
    for (const [i, value] of fast.surface.data.entries()) {
      maxDifference = Math.max(maxDifference, Math.abs(value - (general.surface.data[i] ?? 0)));
    }
    expect(maxDifference).toBeLessThan(1e-5);
  }
});

it('preserves chromatic aberration and frame clipping through precomputed refractMap blur passes', async () => {
  const ck = await loadSkia();
  const { layer, background, shadow } = scene();
  const params: LiquidGlassParams = {
    ...Material,
    transparent: true,
    blurRadiusPx: 8,
    refractionStrengthPx: -14,
    refractionHeightPx: 18,
    aberration: 0.8,
    layerBounds: [0.22, 0.2, 0.56, 0.6],
  };
  const first = renderLiquidGlassWithBounds(layer, background, shadow, params, true, ck);
  const second = renderLiquidGlassWithBounds(layer, background, shadow, params, true, ck);
  expect(second.rect).toEqual(first.rect);
  expect(second.surface.data).toEqual(first.surface.data);
  // Clipped outside layerBounds + margin must remain transparent.
  expectPixel(first.surface, 10, 53, [0, 0, 0, 0]);
  // Interior pixel has non-empty blurred refracted color.
  const idx = (53 * Size + 48) * 4;
  expect(first.surface.data[idx + 3]).toBeGreaterThan(0.5);
});

it('rounds translucent glass like the original float32 shader at a byte boundary', async () => {
  await loadSkia();
  const size = 65;
  const layer = createSurface(size);
  layer.data.fill(1);
  const background = createSurface(size);
  for (let i = 3; i < background.data.length; i += 4) {
    background.data[i] = 1;
  }
  const glass = renderLiquidGlass(layer, background, undefined, {
    ...Material,
    transparent: false,
    paintAlpha: 1,
    layerBounds: [0, 0, 1, 1],
    placement: 'off',
    refractionStrengthPx: 0,
    translucency: 0.53,
  });
  // Using double precision until the last step rounds this row down to 230.
  const red = glass.data[(23 * size + 32) * 4] ?? 0;
  expect(Math.round(red * 255)).toBe(231);
});

it('clears gaps between disjoint glass tiles when reusing a scratch surface and drawing in place', async () => {
  const ck = await loadSkia();
  const size = 320;
  const background = createSurface(size);
  background.data.fill(1);
  const material: LiquidGlassParams = { ...Material, layerBounds: [0, 0, 1, 1], blurRadiusPx: 6 };
  const layer = createSurface(size);
  for (let y = 4; y < size - 4; y++) {
    for (const x of [8, size - 48]) {
      layer.data.fill(1, (y * size + x) * 4, (y * size + x + 40) * 4);
    }
  }
  const expected = renderLiquidGlassWithBounds(layer, background, undefined, material, false, ck);
  renderLiquidGlassWithBounds(background, background, undefined, material, false, ck);
  renderLiquidGlassWithBounds(layer, background, undefined, material, false, ck, layer);
  for (const y of [48, 240]) {
    expectPixel(layer, 160, y, [0, 0, 0, 0]);
    expect(layer.data[(y * size + 24) * 4 + 3]).toBeGreaterThan(0);
  }
  expect(layer.data.every((value, i) => value === expected.surface.data[i])).toBe(true);
});
