import type { Rasterizer } from '#image-engine';
import { readImageSize } from '#recipe/image-size';

/** Keep the OpenPencil renderer out of validation, project loading and CLI help. */
export const ArtworkRasterizer: Rasterizer = {
  async rasterizeSvg(svg, width, height) {
    const { rasterizeArtwork } = await import('./skia-artwork.ts');
    return rasterizeArtwork(svg, width, height);
  },
  measureImage: async (bytes, mimeType) => readImageSize(bytes, mimeType),
};
