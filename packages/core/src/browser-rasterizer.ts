import type { ImageEngine, Rasterizer } from '#image-engine';
import { createPixelImageEngine } from '#packaging/pixel-engine';
import { ArtworkRasterizer } from '#renderer/artwork';

/** Both the window and workers can rasterize directly, without a DOM. */
export function createBrowserRasterizer(): Rasterizer {
  return {
    ...ArtworkRasterizer,
    async rasterizeSvg(svg, width, height) {
      const { rasterizeArtwork } = await import('#renderer/skia-artwork');
      return rasterizeArtwork(svg, width, height, 'auto');
    },
  };
}

/** Exports use software Skia on both hosts to avoid driver-specific antialiasing. */
export function createBrowserImageEngine(): ImageEngine {
  return createPixelImageEngine(ArtworkRasterizer);
}
