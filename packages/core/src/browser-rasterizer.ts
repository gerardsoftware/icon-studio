// Rasterizes SVG with the browser's own renderer, and bridges it to Web Workers. Workers have no `Image` that
// can decode SVG, so a worker renders with `connectRasterizer(port)` while the main thread answers with
// `serveRasterizer(port, createBrowserRasterizer())`. The DOM types are declared structurally, so the package
// compiles without the `dom` lib and this module loads, unused, in Node.

import type { ImageEngine, Rasterizer } from '#image-engine';
import { createPixelImageEngine } from '#packaging/pixel-engine';
import { encodeBase64 } from '#recipe/encoding';
import { readImageSize } from '#recipe/image-size';
import type { PixelBuffer } from '#renderer/pixel-buffer';

interface ImageDataLike {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

interface Context2dLike {
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  drawImage(image: ImageLike, x: number, y: number, width: number, height: number): void;
  getImageData(x: number, y: number, width: number, height: number): ImageDataLike;
}

interface CanvasLike {
  width: number;
  height: number;
  getContext(
    type: '2d',
    options?: { readonly willReadFrequently?: boolean; readonly colorSpace?: string },
  ): Context2dLike | null;
}

interface ImageLike {
  src: string;
  decode(): Promise<void>;
}

interface BrowserScope {
  readonly Image?: new (width?: number, height?: number) => ImageLike;
  readonly OffscreenCanvas?: new (width: number, height: number) => CanvasLike;
  readonly document?: { createElement(tag: 'canvas'): CanvasLike };
}

const PlacedImageWrapper =
  /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="\d+" height="\d+" viewBox="0 0 \d+ \d+"><image x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)" preserveAspectRatio="none" href="([^"]+)"(?: transform="rotate\(([^ ]+) ([^ ]+) ([^)]+)\)")?\/><\/svg>$/;
const MaxDecodedImages = 32;

/**
 * A rasterizer over the browser's `Image` and canvas: SVG decodes as an image, draws at its declared size and
 * reads back as straight RGBA. Needs a window; in a worker use `connectRasterizer`.
 */
export function createBrowserRasterizer(): Rasterizer {
  // Browser globals are not in this package's TypeScript lib, so they are read through structural types.
  const scope = getBrowserScope();
  let canvas: CanvasLike | undefined;
  const decodedCache = new Map<string, Promise<ImageLike>>();
  const getCanvas = (width: number, height: number) => {
    canvas ??= scope.OffscreenCanvas
      ? new scope.OffscreenCanvas(width, height)
      : scope.document?.createElement('canvas');
    if (!canvas) {
      throw new Error('No canvas is available; rasterize on the main thread and use connectRasterizer in workers');
    }
    canvas.width = width;
    canvas.height = height;
    return canvas;
  };
  const decodeHref = (ImageCtor: new (width?: number, height?: number) => ImageLike, href: string) => {
    const known = decodedCache.get(href);
    if (known) {
      decodedCache.delete(href);
      decodedCache.set(href, known);
      return known;
    }
    const pending = (async () => {
      const image = new ImageCtor();
      image.src = href;
      await image.decode();
      return image;
    })().catch((error: unknown) => {
      decodedCache.delete(href);
      throw error;
    });
    decodedCache.set(href, pending);
    if (decodedCache.size > MaxDecodedImages) {
      const oldest = decodedCache.keys().next().value;
      if (oldest !== undefined) {
        decodedCache.delete(oldest);
      }
    }
    return pending;
  };

  return {
    ownsBuffer: true,
    rasterizeSvg: async (svg: string, width: number, height: number): Promise<PixelBuffer> => {
      if (!scope.Image) {
        throw new Error('This context cannot decode SVG images; rasterize on the main thread with serveRasterizer');
      }
      // Layer placements wrap one data URL, so reuse the decoded source across moves and scales.
      const placed = PlacedImageWrapper.exec(svg);
      const [, x = '0', y = '0', w = String(width), h = String(height), href, degrees, cx, cy] = placed ?? [];
      let image: ImageLike;
      if (href !== undefined) {
        image = await decodeHref(scope.Image, href);
      } else {
        image = new scope.Image(width, height);
        image.src = `data:image/svg+xml;base64,${encodeBase64(new TextEncoder().encode(svg))}`;
        await image.decode();
      }

      // Only touch the shared canvas after decoding. Concurrent requests may decode in either order.
      const context = getCanvas(width, height).getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
      if (!context) {
        throw new Error('Cannot create a 2D canvas context');
      }
      if (degrees !== undefined) {
        context.translate(Number(cx), Number(cy));
        context.rotate((Number(degrees) * Math.PI) / 180);
        context.translate(-Number(cx), -Number(cy));
      }
      context.drawImage(image, Number(x), Number(y), Number(w), Number(h));
      const { data } = context.getImageData(0, 0, width, height);
      return { width, height, data };
    },
    measureImage: async (bytes: Uint8Array, mimeType: string) => readImageSize(bytes, mimeType),
  };
}

/** The full image engine for a browser window: canvas rasterization, everything else in TypeScript. */
export function createBrowserImageEngine(): ImageEngine {
  return createPixelImageEngine(createBrowserRasterizer());
}

/** The part of `MessagePort`, `Worker` and a worker's `self` the bridge uses. */
export interface MessagePortLike {
  postMessage(message: unknown, transfer?: ReadonlyArray<unknown>): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener?(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  /** `MessagePort`s queue messages until started; workers and `self` have no `start`. */
  start?(): void;
}

const RasterizeRequestType = 'icon-studio:rasterize';
const RasterizeResponseType = 'icon-studio:rasterized';

interface RasterizeRequest {
  readonly type: typeof RasterizeRequestType;
  readonly id: number;
  readonly svg: string;
  readonly width: number;
  readonly height: number;
}

type RasterizeResponse =
  | {
      readonly type: typeof RasterizeResponseType;
      readonly id: number;
      readonly width: number;
      readonly height: number;
      readonly buffer: ArrayBuffer;
    }
  | { readonly type: typeof RasterizeResponseType; readonly id: number; readonly error: string };

/**
 * Answers `connectRasterizer` requests arriving on `port` with `rasterizer`, transferring the pixels. Run it on
 * the main thread for each worker. Returns a function that stops serving.
 */
export function serveRasterizer(port: MessagePortLike, rasterizer: Rasterizer): () => void {
  const listener = (event: { readonly data: unknown }) => {
    const request = event.data;
    if (!isMessage<RasterizeRequest>(request, RasterizeRequestType)) {
      return;
    }
    const sendError = (error: unknown) => {
      const response: RasterizeResponse = {
        type: RasterizeResponseType,
        id: request.id,
        error: error instanceof Error ? error.message : String(error),
      };
      port.postMessage(response);
    };
    rasterizer.rasterizeSvg(request.svg, request.width, request.height).then((pixels) => {
      try {
        postPixels(port, request.id, pixels, rasterizer.ownsBuffer === true);
      } catch (error: unknown) {
        sendError(error);
      }
    }, sendError);
  };
  port.addEventListener('message', listener);
  port.start?.();
  return () => port.removeEventListener?.('message', listener);
}

/**
 * A rasterizer that asks the `serveRasterizer` at the other end of `port` to draw, for renderers in workers.
 * Measuring images needs no canvas and runs locally.
 */
export function connectRasterizer(port: MessagePortLike): Rasterizer {
  const pending = new Map<
    number,
    { readonly resolve: (pixels: PixelBuffer) => void; readonly reject: (error: Error) => void }
  >();
  let nextId = 0;
  port.addEventListener('message', (event) => {
    const response = event.data;
    if (!isMessage<RasterizeResponse>(response, RasterizeResponseType)) {
      return;
    }
    const request = pending.get(response.id);
    pending.delete(response.id);
    if ('error' in response) {
      request?.reject(new Error(response.error));
      return;
    }
    request?.resolve({ width: response.width, height: response.height, data: new Uint8ClampedArray(response.buffer) });
  });
  port.start?.();

  return {
    rasterizeSvg: (svg: string, width: number, height: number) =>
      new Promise<PixelBuffer>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        const request: RasterizeRequest = { type: RasterizeRequestType, id, svg, width, height };
        port.postMessage(request);
      }),
    measureImage: async (bytes: Uint8Array, mimeType: string) => readImageSize(bytes, mimeType),
  };
}

function isMessage<T extends { readonly type: string }>(value: unknown, type: T['type']): value is T {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === type;
}

function isArrayBuffer(buffer: ArrayBufferLike): buffer is ArrayBuffer {
  return Object.prototype.toString.call(buffer) === '[object ArrayBuffer]';
}

function copyToArrayBuffer(data: Uint8ClampedArray): ArrayBuffer {
  const copy = new ArrayBuffer(data.byteLength);
  new Uint8Array(copy).set(data);
  return copy;
}

/**
 * Transfers `pixels.data.buffer` directly when the rasterizer explicitly grants ownership (`ownsBuffer: true`)
 * and the view spans a full `ArrayBuffer`; copies otherwise so shared/cached buffers are never detached.
 */
function postPixels(port: MessagePortLike, id: number, pixels: PixelBuffer, ownsBuffer: boolean) {
  const { width, height, data } = pixels;
  const canTransferDirectly =
    ownsBuffer && isArrayBuffer(data.buffer) && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength;
  const buffer = canTransferDirectly ? data.buffer : copyToArrayBuffer(data);
  const response: RasterizeResponse = { type: RasterizeResponseType, id, width, height, buffer };
  port.postMessage(response, [response.buffer]);
}

/** The global scope seen through the browser APIs the rasterizer uses; each one is absent outside a browser. */
function getBrowserScope(): BrowserScope {
  const scope: object = globalThis;
  return scope;
}
