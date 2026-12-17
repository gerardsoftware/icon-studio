// The Node image engine: sharp (libvips with resvg) rasterizes SVG, resamples and encodes PNGs. The CLI's
// default; browsers use `createPixelImageEngine` instead.

import sharp from 'sharp';
import type { OverlayOptions } from 'sharp';

import type { DownsampleOptions, ImageEngine, SvgRasterOptions } from '#image-engine';
import type { PixelBuffer } from '#renderer/pixel-buffer';
import type { AlphaPolicy, Rgb } from './types.ts';

const White: Rgb = { r: 255, g: 255, b: 255 };
export const Lanczos = { kernel: sharp.kernel.lanczos3, fit: 'fill' } as const;
const Transparent = { r: 0, g: 0, b: 0, alpha: 0 };
// Vector art renders at this multiple of the output size before Lanczos reduction, so small sizes stay crisp.
const Supersample = 4;
const MaxRenderSize = 4096;
// The macOS app icon shadow: about 1% vertical offset, 1.2% blur, 30% black.
const ShadowOffset = 0.01;
const ShadowBlur = 0.012;
const ShadowOpacity = 0.3;
const MinimumBlurSigma = 0.3;

/** Rasterizes, resamples and encodes with sharp. */
export const SharpImageEngine: ImageEngine = {
  rasterizeSvg: async (svg: string): Promise<PixelBuffer> => {
    const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return {
      width: info.width,
      height: info.height,
      data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length),
    };
  },

  measureImage: async (bytes: Uint8Array) => {
    const { width, height } = await sharp(bytes).metadata();
    return { width, height };
  },

  encodeRender: async (pixels: PixelBuffer, size: number) => {
    let image = sharp(Buffer.from(pixels.data.buffer, pixels.data.byteOffset, pixels.data.length), {
      raw: { width: pixels.width, height: pixels.height, channels: 4 },
    });
    if (pixels.width !== size || pixels.height !== size) {
      image = image.resize(size, size, Lanczos);
    }
    return new Uint8Array(await image.png().toBuffer());
  },

  downsamplePng: async (master: Uint8Array, targetSize: number, options: DownsampleOptions) => {
    const innerSize = Math.max(1, Math.round(targetSize * (options.insetScale ?? 1)));
    const inner = await sharp(master).resize(innerSize, innerSize, Lanczos).png().toBuffer();
    const placed =
      innerSize === targetSize ? inner : await placeOnCanvas(inner, targetSize, options.dropShadow === true);
    return encodePng(placed, options);
  },

  renderSvgToPng: async (svg: string, size: number, options: SvgRasterOptions) => {
    const source = Buffer.from(svg);
    const metadata = await sharp(source).metadata();
    const innerSize = Math.max(1, Math.round(size * (options.scale ?? 1)));
    const renderSize = Math.min(MaxRenderSize, innerSize * Supersample);
    // SVGs rasterize at 72 DPI by default, so density scales the longer edge to `renderSize`.
    const density = (72 * renderSize) / Math.max(metadata.width, metadata.height);
    const inner = await sharp(source, { density })
      .resize(innerSize, innerSize, { kernel: sharp.kernel.lanczos3, fit: 'contain', background: Transparent })
      .png()
      .toBuffer();
    const placed = innerSize === size ? inner : await placeOnCanvas(inner, size, false);
    return encodePng(placed, options);
  },

  applyCircleMask: (png: Uint8Array, size: number) => maskWithShape(png, size, circleShape(size)),
};

/** Centers an image on a transparent square canvas, cropping oversized artwork and optionally adding a soft shadow. */
async function placeOnCanvas(inner: Buffer, size: number, withShadow: boolean) {
  const { width, height } = await sharp(inner).metadata();
  if (width > size || height > size) {
    const cropWidth = Math.min(width, size);
    const cropHeight = Math.min(height, size);
    const cropped = await sharp(inner)
      .extract({
        left: Math.floor((width - cropWidth) / 2),
        top: Math.floor((height - cropHeight) / 2),
        width: cropWidth,
        height: cropHeight,
      })
      .png()
      .toBuffer();
    if (cropWidth === size && cropHeight === size) {
      return cropped;
    }
    return placeOnCanvas(cropped, size, withShadow);
  }
  const margin = Math.floor((size - width) / 2);
  const layers: Array<OverlayOptions> = [];
  if (withShadow) {
    const { data, info } = await sharp(inner).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const silhouette = Buffer.alloc(data.length);
    for (let index = 3; index < data.length; index += 4) {
      silhouette[index] = Math.round((data[index] ?? 0) * ShadowOpacity);
    }
    const offset = Math.min(Math.round(size * ShadowOffset), size - width - margin);
    const extended = await sharp(silhouette, { raw: { width: info.width, height: info.height, channels: 4 } })
      .extend({
        top: margin + offset,
        bottom: size - width - margin - offset,
        left: margin,
        right: size - width - margin,
        background: Transparent,
      })
      .png()
      .toBuffer();
    const blurred = await sharp(extended)
      .blur(Math.max(MinimumBlurSigma, size * ShadowBlur))
      .png()
      .toBuffer();
    layers.push({ input: blurred, left: 0, top: 0 });
  }
  layers.push({ input: inner, left: margin, top: margin });
  return sharp({ create: { width: size, height: size, channels: 4, background: Transparent } })
    .composite(layers)
    .png()
    .toBuffer();
}

async function encodePng(png: Buffer, options: { readonly alpha: AlphaPolicy; readonly background?: Rgb }) {
  if (options.alpha === 'opaque') {
    return new Uint8Array(
      await sharp(png)
        .flatten({ background: options.background ?? White })
        .removeAlpha()
        .png({ compressionLevel: 9 })
        .toBuffer(),
    );
  }
  return new Uint8Array(await sharp(png).ensureAlpha().png({ compressionLevel: 9 }).toBuffer());
}

/** Keeps the pixels of `png` inside `shape`, SVG markup in a `size` × `size` coordinate space. */
export async function maskWithShape(png: Uint8Array, size: number, shape: string) {
  const mask = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><g fill="#FFFFFF">${shape}</g></svg>`;
  return new Uint8Array(
    await sharp(png)
      .ensureAlpha()
      .composite([{ input: Buffer.from(mask), blend: 'dest-in' }])
      .png({ compressionLevel: 9 })
      .toBuffer(),
  );
}

export function circleShape(size: number) {
  return `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/>`;
}
