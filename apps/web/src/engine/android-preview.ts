import { AdaptiveSafeZoneScale, getForegroundScale, resolveTargetOverride } from '@icon-studio/core/browser';
import type { IconConfigV1 } from '@icon-studio/core/browser';

const AdaptiveLayerDp = 108;
const LauncherViewportDp = 72;
export const AndroidLayerScale = AdaptiveLayerDp / LauncherViewportDp;

export const ThemedForeground = [28, 42, 75] as const;
export const ThemedBackground = [220, 227, 248] as const;

export function getAndroidPreviewLayerSize(viewportSize: number) {
  return Math.round((viewportSize * AdaptiveLayerDp) / LauncherViewportDp);
}

/** Width of the editable recipe frame relative to the launcher's cropped viewport. */
export function monoCanvasScale(config: IconConfigV1) {
  const scale = getForegroundScale(resolveTargetOverride(config, 'android'));
  return AndroidLayerScale * AdaptiveSafeZoneScale * scale;
}

export function getAndroidViewportSize(layerSize: number) {
  return Math.round((layerSize * LauncherViewportDp) / AdaptiveLayerDp);
}

/**
 * Samples the center of Android's adaptive layers. A themed preview uses only the foreground's alpha and
 * illustrates one launcher palette.
 */
export function composeAndroidViewport(
  foreground: Uint8ClampedArray,
  layerSize: number,
  viewportSize: number,
  background?: Uint8ClampedArray,
) {
  const inset = Math.floor((layerSize - viewportSize) / 2);
  const output = new Uint8ClampedArray(viewportSize * viewportSize * 4);
  for (let y = 0; y < viewportSize; y++) {
    for (let x = 0; x < viewportSize; x++) {
      const source = ((y + inset) * layerSize + x + inset) * 4;
      const target = (y * viewportSize + x) * 4;
      const foregroundAlpha = (foreground[source + 3] ?? 0) / 255;
      const backgroundAlpha = (background?.[source + 3] ?? 0) / 255;
      for (let channel = 0; channel < 3; channel++) {
        const ink = background ? (foreground[source + channel] ?? 0) : (ThemedForeground[channel] ?? 0);
        const plate = background
          ? (background[source + channel] ?? 0) * backgroundAlpha + 255 * (1 - backgroundAlpha)
          : (ThemedBackground[channel] ?? 0);
        output[target + channel] = Math.round(ink * foregroundAlpha + plate * (1 - foregroundAlpha));
      }
      output[target + 3] = 255;
    }
  }
  return output;
}

/** Bake the sample launcher's 30% corner radius into the simulation only, so sharing uses the same mask. */
export function maskLauncherPreview(pixels: Uint8ClampedArray, size: number) {
  const radius = size * 0.3;
  for (let y = 0; y < radius; y++) {
    for (let x = 0; x < radius; x++) {
      const distance = Math.hypot(radius - x - 0.5, radius - y - 0.5);
      const alpha = 255 * (radius + 0.5 - distance);
      const right = size - 1 - x;
      const bottom = size - 1 - y;
      pixels[4 * (y * size + x) + 3] = alpha;
      pixels[4 * (y * size + right) + 3] = alpha;
      pixels[4 * (bottom * size + x) + 3] = alpha;
      pixels[4 * (bottom * size + right) + 3] = alpha;
    }
  }
}
