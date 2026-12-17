// The seam between icon rendering and the platform that draws pixels. The renderer only needs a `Rasterizer`;
// packagers need a full `ImageEngine`. Node uses sharp (`SharpImageEngine`); browsers and workers use
// `createPixelImageEngine` over a canvas rasterizer, so no runtime-specific module reaches the shared pipeline.

import { Effect } from 'effect';

import { PackageError } from '#errors';
import { readPngSize } from '#packaging/png';
import type { AlphaPolicy, Rgb } from '#packaging/types';
import type { ImageSize } from '#recipe/image-size';
import type { PixelBuffer } from '#renderer/pixel-buffer';

/** Draws SVG markup to pixels and measures images: the only platform services the glass renderer uses. */
export interface Rasterizer {
  /**
   * Rasterizes `svg`, whose root declares `width` × `height` pixels, to straight RGBA of exactly that size.
   * Embedded `<image>` elements use base64 `data:` URLs.
   */
  readonly rasterizeSvg: (svg: string, width: number, height: number) => Promise<PixelBuffer>;
  /** The natural size of an SVG, PNG or JPEG, or 0 × 0 when it has none. */
  readonly measureImage: (bytes: Uint8Array, mimeType: string) => Promise<ImageSize>;
  /**
   * True when every `rasterizeSvg` result transfers exclusive ownership of its `PixelBuffer.data` buffer to the
   * caller (never reused or cached). Enables zero-copy `postMessage` transfer in `serveRasterizer`.
   */
  readonly ownsBuffer?: boolean;
}

export interface DownsampleOptions {
  readonly alpha: AlphaPolicy;
  /** The color behind transparent pixels when `alpha` is `opaque`. Defaults to white. */
  readonly background?: Rgb;
  /** Shrinks the artwork to this fraction of the canvas, centered on transparency, such as `824 / 1024` for macOS. */
  readonly insetScale?: number;
  /** Adds a soft drop shadow under inset artwork, as macOS draws under app icons. */
  readonly dropShadow?: boolean;
}

export interface SvgRasterOptions {
  readonly alpha: AlphaPolicy;
  /** The fraction of the canvas the artwork fills, centered. Defaults to 1. */
  readonly scale?: number;
  readonly background?: Rgb;
}

/**
 * Every pixel operation the renderer and packagers need. Methods receive validated input (see `createImageOps`)
 * and return encoded PNG bytes.
 */
export interface ImageEngine extends Rasterizer {
  /** Encodes a rendered icon as a `size` × `size` RGBA PNG, reducing larger renders with Lanczos3. */
  readonly encodeRender: (pixels: PixelBuffer, size: number) => Promise<Uint8Array>;
  /** Reduces a square PNG master to `size` with Lanczos3, insetting and shadowing it as `options` asks. */
  readonly downsamplePng: (master: Uint8Array, size: number, options: DownsampleOptions) => Promise<Uint8Array>;
  /** Rasterizes `svg` contain-fitted and centered in `size` × `size`, supersampled then reduced with Lanczos3. */
  readonly renderSvgToPng: (svg: string, size: number, options: SvgRasterOptions) => Promise<Uint8Array>;
  /** Clips a `size` × `size` PNG to an antialiased circle. */
  readonly applyCircleMask: (png: Uint8Array, size: number) => Promise<Uint8Array>;
}

/** The engine's packaging operations as effects, with input checks shared by every engine. */
export interface ImageOps {
  readonly downsamplePng: (
    master: Uint8Array,
    targetSize: number,
    options: DownsampleOptions,
  ) => Effect.Effect<Uint8Array, PackageError>;
  readonly renderSvgToPng: (
    svg: string,
    size: number,
    options: SvgRasterOptions,
  ) => Effect.Effect<Uint8Array, PackageError>;
  readonly applyCircleMask: (png: Uint8Array, size: number) => Effect.Effect<Uint8Array, PackageError>;
}

export function createImageOps(engine: ImageEngine): ImageOps {
  const downsamplePng = Effect.fn('downsamplePng')(function* (
    master: Uint8Array,
    targetSize: number,
    options: DownsampleOptions,
  ): Effect.fn.Return<Uint8Array, PackageError> {
    const size = yield* readSize(master, 'Cannot read the master image');
    if (size.width < targetSize || size.height < targetSize) {
      return yield* Effect.fail(
        new PackageError({
          target: 'image',
          message: `Refusing to upscale a ${size.width} × ${size.height} master to ${targetSize}px; render a larger master`,
        }),
      );
    }
    return yield* tryImage(`Cannot resize to ${targetSize}px`, () => engine.downsamplePng(master, targetSize, options));
  });

  const renderSvgToPng = Effect.fn('renderSvgToPng')(function* (
    svg: string,
    size: number,
    options: SvgRasterOptions,
  ): Effect.fn.Return<Uint8Array, PackageError> {
    return yield* tryImage(`Cannot rasterize the SVG at ${size}px`, () => engine.renderSvgToPng(svg, size, options));
  });

  const applyCircleMask = Effect.fn('applyCircleMask')(function* (
    png: Uint8Array,
    size: number,
  ): Effect.fn.Return<Uint8Array, PackageError> {
    const actual = yield* readSize(png, 'Cannot read the image');
    if (actual.width !== size || actual.height !== size) {
      return yield* Effect.fail(
        new PackageError({
          target: 'image',
          message: `Expected a ${size}px image to mask, got ${actual.width} × ${actual.height}`,
        }),
      );
    }
    return yield* tryImage('Cannot apply the circle mask', () => engine.applyCircleMask(png, size));
  });

  return { downsamplePng, renderSvgToPng, applyCircleMask };
}

function readSize(png: Uint8Array, message: string) {
  const size = readPngSize(png);
  return size
    ? Effect.succeed(size)
    : Effect.fail(new PackageError({ target: 'image', message: `${message}: not a PNG` }));
}

function tryImage<A>(message: string, run: () => Promise<A>) {
  return Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new PackageError({
        target: 'image',
        message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      }),
  });
}
