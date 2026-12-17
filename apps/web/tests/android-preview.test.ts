import { expect, it } from 'vite-plus/test';

import { composeAndroidViewport, getAndroidPreviewLayerSize, monoCanvasScale } from '#engine/android-preview';

it('frames a themed silhouette in the same launcher viewport as the adaptive icon', () => {
  const viewport = 4;
  const layerSize = getAndroidPreviewLayerSize(viewport);
  expect(layerSize).toBe(6);
  const foreground = new Uint8ClampedArray(layerSize * layerSize * 4);

  foreground.set([255, 0, 0, 255], 0); // Outside the launcher viewport.
  foreground.set([255, 0, 0, 255], (layerSize + 1) * 4);
  foreground.set([0, 255, 0, 255], (layerSize + 2) * 4);
  foreground.set([255, 255, 255, 128], (layerSize + 4) * 4);

  const themed = composeAndroidViewport(foreground, layerSize, viewport);
  expect(themed.length).toBe(viewport * viewport * 4);
  const ink = themed.slice(0, 4);
  const cutout = themed.slice(8, 12);
  expect(ink[3]).toBe(255);
  expect(cutout[3]).toBe(255);
  expect(ink).not.toEqual(cutout);
  expect(themed.slice(4, 8)).toEqual(ink); // A different source color uses the same tint.
  expect(themed.slice(-4)).toEqual(cutout);
  expect(themed.slice(12, 16)).not.toEqual(ink);
  expect(themed.slice(12, 16)).not.toEqual(cutout);
});

it('matches the gesture frame to the 66 dp safe zone within the launcher viewport', () => {
  const config = { schemaVersion: 1, recipe: { layers: [] } } as const;
  expect(monoCanvasScale(config) * 72).toBeCloseTo(66);
  const adjusted = { ...config, targets: { android: { foregroundScale: 1.25, padding: 20 } } };
  expect(monoCanvasScale(adjusted) * 72).toBeCloseTo(66 * 1.25 * 0.6);
});
