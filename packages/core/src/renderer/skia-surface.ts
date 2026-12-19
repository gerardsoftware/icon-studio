// Optional WebGL2-backed offscreen Skia surface factory for workers, the main thread, and Node.
import type { CanvasKit, GrDirectContext, Surface, WebGLContextHandle, WebGLOptions } from '@open-pencil/canvaskit';

/** Minimal WebGL2 context surface used without pulling DOM lib types into core. */
interface WebGL2ContextLike {
  isContextLost(): boolean;
  getParameter(pname: number): number | string | boolean | null;
}

interface WebGL2ContextAttributes {
  readonly alpha: boolean;
  readonly antialias: boolean;
  readonly depth: boolean;
  readonly stencil: boolean;
  readonly premultipliedAlpha: boolean;
  readonly preserveDrawingBuffer: boolean;
  readonly failIfMajorPerformanceCaveat: boolean;
}

type WebGLCanvasTarget = Parameters<CanvasKit['GetWebGLContext']>[0];

/** Minimal OffscreenCanvas contract shared by browser windows and workers. */
interface OffscreenCanvasLike {
  getContext(contextId: 'webgl2', options?: WebGL2ContextAttributes): WebGL2ContextLike | null;
  addEventListener?(type: 'webglcontextlost', listener: () => void): void;
  removeEventListener?(type: 'webglcontextlost', listener: () => void): void;
}

type RenderOffscreenCanvas = OffscreenCanvasLike & WebGLCanvasTarget;
type OffscreenCanvasConstructor = new (width: number, height: number) => RenderOffscreenCanvas;

interface GlobalScope {
  readonly OffscreenCanvas?: unknown;
  readonly WebGL2RenderingContext?: unknown;
  readonly WebGLRenderingContext?: unknown;
}

interface ActiveGpuContext {
  readonly kind: 'ready';
  readonly gl: WebGL2ContextLike;
  readonly handle: WebGLContextHandle;
  readonly grContext: GrDirectContext;
  readonly maxSize: number;
  readonly detach: () => void;
  lost: boolean;
}

type GpuContextState =
  | ActiveGpuContext
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'retry'; readonly retryAfter: number };

const MaxTextureSizeParam = 0x0d_33;
const MaxRenderbufferSizeParam = 0x84_e8;
const RecoveryDelayMs = 1000;
const ProbeExpectedRgba = [255, 128, 64, 128] as const;
const ProbeTolerance = 8;

/** Attributes for the 1×1 carrier canvas; real drawing uses offscreen Skia render targets. */
const WebGLAttributes: WebGL2ContextAttributes = {
  alpha: true,
  antialias: false,
  depth: false,
  stencil: true,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  failIfMajorPerformanceCaveat: true,
};

const WebGLKitOptions: WebGLOptions = {
  alpha: 1,
  antialias: 0,
  depth: 0,
  stencil: 8,
  premultipliedAlpha: 1,
  preserveDrawingBuffer: 0,
  failIfMajorPerformanceCaveat: 1,
  majorVersion: 2,
};

const Contexts = new WeakMap<CanvasKit, GpuContextState>();

/**
 * Creates a transparent `width × height` RGBA_8888 sRGB CanvasKit surface.
 *
 * Uses a reusable `OffscreenCanvas` WebGL2 context and an offscreen Skia render target when a
 * hardware-capable WebGL2 context is available (main thread or worker), and falls back to a
 * software `ck.MakeSurface` in Node, when WebGL2 is unavailable or lost, or when the requested
 * dimensions exceed GPU limits.
 *
 * GPU surfaces use premultiplied alpha internally because Skia Ganesh requires it for FBO render
 * targets; `readPixels` converts cleanly to either `Premul` or `Unpremul` and `flush()` preserves
 * the offscreen alpha buffer.
 */
export function makeRenderSurface(ck: CanvasKit, width: number, height: number): Surface | null {
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  const targetWidth = Math.trunc(width);
  const targetHeight = Math.trunc(height);
  if (targetWidth <= 0 || targetHeight <= 0) {
    return null;
  }

  const gpuSurface = tryMakeGpuSurface(ck, targetWidth, targetHeight);
  return gpuSurface ?? ck.MakeSurface(targetWidth, targetHeight);
}

function tryMakeGpuSurface(ck: CanvasKit, width: number, height: number): Surface | null {
  const OffscreenCanvasCtor = getOffscreenCanvasConstructor(ck);
  if (!OffscreenCanvasCtor) {
    return null;
  }

  let context = getOrCreateContext(ck, OffscreenCanvasCtor);
  if (!context || width > context.maxSize || height > context.maxSize) {
    return null;
  }

  const surface = allocateRenderTarget(ck, context, width, height);
  if (surface) {
    return surface;
  }

  // If the context died right as the render target was requested, rebuild once before falling back.
  if (!isContextUsable(context)) {
    abandonContext(ck, context);
    context = createGpuContext(ck, OffscreenCanvasCtor);
    if (!context) {
      Contexts.set(ck, { kind: 'retry', retryAfter: Date.now() + RecoveryDelayMs });
      return null;
    }
    Contexts.set(ck, context);
    if (width <= context.maxSize && height <= context.maxSize) {
      return allocateRenderTarget(ck, context, width, height);
    }
  }

  return null;
}

function allocateRenderTarget(ck: CanvasKit, context: ActiveGpuContext, width: number, height: number): Surface | null {
  if (!isContextUsable(context)) {
    return null;
  }
  try {
    const surface = ck.MakeRenderTarget(context.grContext, {
      width,
      height,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Premul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!surface) {
      return null;
    }
    // Recycled Ganesh scratch textures can hold prior pixels; match ck.MakeSurface's transparent start.
    surface.getCanvas().clear(ck.TRANSPARENT);
    return surface;
  } catch {
    return null;
  }
}

function getOrCreateContext(ck: CanvasKit, OffscreenCanvasCtor: OffscreenCanvasConstructor): ActiveGpuContext | null {
  const cached = Contexts.get(ck);
  if (cached) {
    if (cached.kind === 'unavailable') {
      return null;
    }
    if (cached.kind === 'retry') {
      if (Date.now() < cached.retryAfter) {
        return null;
      }
      const recovered = createGpuContext(ck, OffscreenCanvasCtor);
      if (!recovered) {
        Contexts.set(ck, { kind: 'retry', retryAfter: Date.now() + RecoveryDelayMs });
        return null;
      }
      Contexts.set(ck, recovered);
      return recovered;
    }
    if (isContextUsable(cached)) {
      return cached;
    }
    abandonContext(ck, cached);
    const rebuilt = createGpuContext(ck, OffscreenCanvasCtor);
    if (!rebuilt) {
      Contexts.set(ck, { kind: 'retry', retryAfter: Date.now() + RecoveryDelayMs });
      return null;
    }
    Contexts.set(ck, rebuilt);
    return rebuilt;
  }

  const created = createGpuContext(ck, OffscreenCanvasCtor);
  if (!created) {
    Contexts.set(ck, { kind: 'unavailable' });
    return null;
  }
  Contexts.set(ck, created);
  return created;
}

function createGpuContext(ck: CanvasKit, OffscreenCanvasCtor: OffscreenCanvasConstructor): ActiveGpuContext | null {
  let canvas: RenderOffscreenCanvas;
  let gl: WebGL2ContextLike | null;
  try {
    canvas = new OffscreenCanvasCtor(1, 1);
    gl = canvas.getContext('webgl2', WebGLAttributes);
  } catch {
    return null;
  }
  if (!gl || gl.isContextLost()) {
    return null;
  }

  const maxSize = readMaxRenderSize(gl);
  if (maxSize <= 0) {
    return null;
  }

  let handle: WebGLContextHandle;
  try {
    handle = ck.GetWebGLContext(canvas, WebGLKitOptions);
  } catch {
    return null;
  }
  if (handle <= 0) {
    return null;
  }

  let grContext: GrDirectContext | null;
  try {
    grContext = ck.MakeWebGLContext(handle);
  } catch {
    safeDeleteContext(ck, handle);
    return null;
  }
  if (!grContext) {
    safeDeleteContext(ck, handle);
    return null;
  }

  if (!verifyRenderTarget(ck, grContext)) {
    disposeGrContext(grContext);
    safeDeleteContext(ck, handle);
    return null;
  }

  const onContextLost = () => {
    abandonContext(ck, entry);
  };
  canvas.addEventListener?.('webglcontextlost', onContextLost);

  const entry: ActiveGpuContext = {
    kind: 'ready',
    gl,
    handle,
    grContext,
    maxSize,
    lost: false,
    detach: () => {
      canvas.removeEventListener?.('webglcontextlost', onContextLost);
    },
  };

  if (!isContextUsable(entry)) {
    abandonContext(ck, entry);
    return null;
  }
  return entry;
}

function isContextUsable(context: ActiveGpuContext): boolean {
  if (context.lost) {
    return false;
  }
  try {
    return !context.gl.isContextLost() && !context.grContext.isDeleted();
  } catch {
    return false;
  }
}

function abandonContext(ck: CanvasKit, context: ActiveGpuContext) {
  if (context.lost) {
    return;
  }
  context.lost = true;
  context.detach();
  if (Contexts.get(ck) === context) {
    // Allow immediate recovery on the next call; if that fails transiently, retry backoff kicks in.
    Contexts.set(ck, { kind: 'retry', retryAfter: 0 });
  }
  disposeGrContext(context.grContext);
  safeDeleteContext(ck, context.handle);
}

/**
 * Confirms an offscreen render target actually renders and reads back semi-transparent alpha.
 * Catches broken or stub WebGL2 drivers where `MakeRenderTarget` succeeds but FBOs are unsupported
 * and `readPixels` returns zeros or uninitialized memory.
 */
function verifyRenderTarget(ck: CanvasKit, grContext: GrDirectContext): boolean {
  let probe: Surface | null;
  try {
    probe = ck.MakeRenderTarget(grContext, {
      width: 1,
      height: 1,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Premul,
      colorSpace: ck.ColorSpace.SRGB,
    });
  } catch {
    return false;
  }
  if (!probe) {
    return false;
  }
  try {
    const canvas = probe.getCanvas();
    canvas.clear(ck.Color4f(1, 0.5, 0.25, 0.5));
    probe.flush();
    const pixels = canvas.readPixels(0, 0, {
      width: 1,
      height: 1,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!pixels || pixels.length < ProbeExpectedRgba.length) {
      return false;
    }
    return ProbeExpectedRgba.every((expected, index) => {
      const actual = pixels[index];
      return actual !== undefined && Math.abs(actual - expected) <= ProbeTolerance;
    });
  } catch {
    return false;
  } finally {
    try {
      probe.dispose();
    } catch {
      // Ignore probe cleanup errors when rejecting an unusable context.
    }
  }
}

function disposeGrContext(grContext: GrDirectContext) {
  try {
    if (!grContext.isDeleted()) {
      grContext.releaseResourcesAndAbandonContext();
      grContext.delete();
    }
  } catch {
    // Ignore errors from an already-lost WebGL/WASM context during cleanup.
  }
}

function safeDeleteContext(ck: CanvasKit, handle: WebGLContextHandle) {
  try {
    ck.deleteContext(handle);
  } catch {
    // Ignore cleanup errors if the context handle was already invalidated.
  }
}

function readMaxRenderSize(gl: WebGL2ContextLike): number {
  try {
    const maxTexture = gl.getParameter(MaxTextureSizeParam);
    const maxRenderbuffer = gl.getParameter(MaxRenderbufferSizeParam);
    if (typeof maxTexture !== 'number' || typeof maxRenderbuffer !== 'number') {
      return 0;
    }
    return Math.min(maxTexture, maxRenderbuffer);
  } catch {
    return 0;
  }
}

function getOffscreenCanvasConstructor(ck: CanvasKit): OffscreenCanvasConstructor | null {
  if (
    typeof ck.GetWebGLContext !== 'function' ||
    typeof ck.MakeWebGLContext !== 'function' ||
    typeof ck.MakeRenderTarget !== 'function'
  ) {
    return null;
  }
  const scope = getGlobalScope();
  // CanvasKit's Emscripten WebGL bridge checks `instanceof WebGLRenderingContext` even for WebGL2.
  if (
    !isOffscreenCanvasConstructor(scope.OffscreenCanvas) ||
    typeof scope.WebGL2RenderingContext !== 'function' ||
    typeof scope.WebGLRenderingContext !== 'function'
  ) {
    return null;
  }
  return scope.OffscreenCanvas;
}

function isOffscreenCanvasConstructor(value: unknown): value is OffscreenCanvasConstructor {
  return typeof value === 'function';
}

function getGlobalScope(): GlobalScope {
  const scope: object = globalThis;
  return scope;
}
