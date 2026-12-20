// Sharp handles lossless PNG I/O. Resampling, placement, shadows and
// flattening use the same pixel math as Studio.
import sharp from 'sharp';

import type { ImageEngine } from '#image-engine';
import { ArtworkRasterizer } from '#renderer/artwork';
import { createPixelImageEngine } from './pixel-engine.ts';
import { flattenToRgb } from './png.ts';

export const Lanczos = { kernel: sharp.kernel.lanczos3, fit: 'fill' } as const;

export function createSharpImageEngine(): ImageEngine {
  return createPixelImageEngine(ArtworkRasterizer, {
    async encode({ data, width, height }, options) {
      const opaque = options.alpha === 'opaque';
      const samples = opaque ? flattenToRgb(data, options.background ?? { r: 255, g: 255, b: 255 }) : data;
      const png = await sharp(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength), {
        raw: { width, height, channels: opaque ? 3 : 4 },
      })
        // Final packaged icons use maximum compression. Render masters
        // keep Sharp's faster default, as they did before shared resizing.
        .png(options.alpha ? { compressionLevel: 9 } : {})
        .toBuffer();
      return new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
    },
    async decode(png) {
      const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      return {
        width: info.width,
        height: info.height,
        data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
      };
    },
  });
}

export const SharpImageEngine = createSharpImageEngine();

/** Keeps the pixels of `png` inside `shape`, SVG markup in a `size` × `size` coordinate space. */
export async function maskWithShape(png: Uint8Array, size: number, shape: string) {
  const mask = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><g fill="#FFFFFF">${shape}</g></svg>`;
  const pixels = await ArtworkRasterizer.rasterizeSvg(mask, size, size);
  return new Uint8Array(
    await sharp(png)
      .ensureAlpha()
      .composite([
        { input: Buffer.from(pixels.data), raw: { width: size, height: size, channels: 4 }, blend: 'dest-in' },
      ])
      .png({ compressionLevel: 9 })
      .toBuffer(),
  );
}

export function circleShape(size: number) {
  return `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/>`;
}
