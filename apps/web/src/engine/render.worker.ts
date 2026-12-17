// Live edits use the fast preview renderer. The Build tab reads the same packaged files as the export ZIP.
import {
  DefaultRenderer,
  buildIconsInMemory,
  connectRasterizer,
  createPixelImageEngine,
  createPreviewRenderer,
  createRendererSession,
  deriveRenderVariant,
  isFallbackWarning,
  packageIcons,
  resolveRecipeFromMemory,
} from '@icon-studio/core/browser';
import type { MessagePortLike, Rasterizer, ResolvedRecipe } from '@icon-studio/core/browser';
import { Effect } from 'effect';

import { customTiles, platformTiles } from '#engine/platform-tiles';
import { describeError, isEngineRequest } from '#engine/protocol';
import type {
  EngineRequest,
  EngineResponse,
  ExportResult,
  PlatformGridResult,
  PreviewTarget,
  PreviewResult,
  RecipeInput,
} from '#engine/protocol';

const MaxRendersPerSession = 240;
const MaxRasterCacheBytes = 48 * 1024 * 1024;
const MaxPreviewCacheBytes = 32 * 1024 * 1024;
const Scope = getWorkerScope();
const RasterizerBridge = createCachedRasterizer(connectRasterizer(Scope));
const Engine = createPixelImageEngine(RasterizerBridge);
const renderPreviewPixels = createPreviewRenderer(Engine, DefaultRenderer);
let session = createRendererSession(Engine, DefaultRenderer);
let renders = 0;
const PreviewCache = new Map<
  string,
  { readonly rgba: Uint8ClampedArray<ArrayBuffer>; readonly warnings: ReadonlyArray<string> }
>();
let previewCacheBytes = 0;
let lastResolved: {
  readonly recipe: string;
  readonly files: RecipeInput['files'];
  readonly value: ResolvedRecipe;
} | null = null;

Scope.addEventListener('message', (event) => {
  const request = event.data;
  if (isEngineRequest(request)) {
    void respond(request);
  }
});

async function respond(request: EngineRequest) {
  try {
    const response = await handle(request);
    post(response, collectTransfers(response));
  } catch (error: unknown) {
    post({ kind: 'error', id: request.id, ...describeError(error) }, []);
  }
}

async function handle(request: EngineRequest): Promise<EngineResponse> {
  switch (request.kind) {
    case 'preview': {
      return { kind: 'preview', id: request.id, value: await renderPreview(request) };
    }
    case 'platforms': {
      return { kind: 'platforms', id: request.id, value: await renderPlatformGrid(request.input, request.target) };
    }
    case 'export': {
      return { kind: 'export', id: request.id, value: await buildExport(request.input, request.targets) };
    }
  }
}

function collectTransfers(response: EngineResponse): ReadonlyArray<ArrayBufferLike> {
  if (response.kind === 'preview') {
    return [response.value.rgba.buffer];
  }
  return [];
}

function post(response: EngineResponse, transfer: ReadonlyArray<ArrayBufferLike>) {
  Scope.postMessage(response, transfer);
}

/** The worker's global scope. The app compiles against the DOM library, which types `self` as a window. */
function getWorkerScope(): MessagePortLike {
  const scope: unknown = globalThis;
  if (!isMessagePort(scope)) {
    throw new Error('render.worker must run in a worker');
  }
  return scope;
}

function isMessagePort(value: unknown): value is MessagePortLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    'postMessage' in value &&
    typeof value.postMessage === 'function' &&
    'addEventListener' in value &&
    typeof value.addEventListener === 'function'
  );
}

/** Reuse rasterized SVGs across frames within a fixed pixel budget. */
function createCachedRasterizer(inner: Rasterizer): Rasterizer {
  const cache = new Map<string, { readonly pixels: ReturnType<Rasterizer['rasterizeSvg']>; readonly bytes: number }>();
  let cachedBytes = 0;
  return {
    rasterizeSvg: (svg, width, height) => {
      const key = `${width}x${height}:${svg}`;
      const existing = cache.get(key);
      if (existing) {
        cache.delete(key);
        cache.set(key, existing);
        return existing.pixels;
      }
      const bytes = width * height * 4;
      const pixels = inner.rasterizeSvg(svg, width, height);
      if (bytes > MaxRasterCacheBytes) {
        return pixels;
      }
      const entry = {
        bytes,
        pixels: pixels.catch((error: unknown) => {
          if (cache.get(key) === entry) {
            cache.delete(key);
            cachedBytes -= bytes;
          }
          throw error;
        }),
      };
      cache.set(key, entry);
      cachedBytes += bytes;
      for (const [oldest, cached] of cache) {
        if (cachedBytes <= MaxRasterCacheBytes) {
          break;
        }
        cache.delete(oldest);
        cachedBytes -= cached.bytes;
      }
      return entry.pixels;
    },
    measureImage: (bytes, mimeType) => inner.measureImage(bytes, mimeType),
  };
}

/** Renders the live studio preview directly at `size` (skipping 1024px supersampling and PNG compression). */
async function renderPreview(request: Extract<EngineRequest, { readonly kind: 'preview' }>): Promise<PreviewResult> {
  const started = performance.now();
  const resolved = await resolve(request.input);
  const { size, enclosure, circleMask } = request.request;

  const variant = deriveRenderVariant(resolved, { size, enclosure, design: 'default' });
  const cacheKey = `${variant.variantKey}:${circleMask}`;
  const cached = getCachedPreview(cacheKey);
  if (cached) {
    return {
      rgba: cached.rgba.slice(),
      size,
      durationMs: performance.now() - started,
      cached: true,
      warnings: cached.warnings,
    };
  }

  const rgba = await renderPreviewPixels(variant.recipe, variant);
  if (circleMask) {
    applyCircleMaskInPlace(rgba, size);
  }
  setCachedPreview(cacheKey, { rgba, warnings: variant.warnings });
  return {
    rgba,
    size,
    durationMs: performance.now() - started,
    cached: false,
    warnings: variant.warnings,
  };
}

async function renderPlatformGrid(input: RecipeInput, target: PreviewTarget): Promise<PlatformGridResult> {
  const started = performance.now();
  const resolved = await resolve(input);
  if (target === 'custom') {
    const result = await Effect.runPromise(
      packageIcons(resolved, getSession(), [], 'icon.json', { exports: resolved.config.output?.exports }),
    );
    return { tiles: customTiles(resolved.config, result), durationMs: performance.now() - started };
  }
  // Tiles look up canonical filenames. Only the ZIP applies the project's output directories.
  const result = await Effect.runPromise(packageIcons(resolved, getSession(), [target], 'icon.json', {}));
  return { tiles: platformTiles(target, result), durationMs: performance.now() - started };
}

function getSession() {
  renders += 1;
  if (renders > MaxRendersPerSession) {
    session = createRendererSession(Engine, DefaultRenderer);
    renders = 0;
  }
  return session;
}

async function buildExport(input: RecipeInput, targets: ExportResult['manifest']['targets']): Promise<ExportResult> {
  const started = performance.now();
  const resolved = await resolve(input);
  const build = await Effect.runPromise(buildIconsInMemory({ resolved, targets, session: getSession() }));
  return {
    manifest: build.manifest,
    zip: build.zip,
    warnings: build.warnings.filter((message) => !isFallbackWarning(message)),
    files: [...build.files].map(([path, bytes]) => ({ path, bytes: bytes.byteLength })),
    durationMs: performance.now() - started,
  };
}

async function resolve(input: RecipeInput): Promise<ResolvedRecipe> {
  if (lastResolved !== null && lastResolved.recipe === input.recipe && sameFileMap(lastResolved.files, input.files)) {
    return lastResolved.value;
  }
  const value = await Effect.runPromise(resolveRecipeFromMemory(input.recipe, input.files));
  lastResolved = { recipe: input.recipe, files: input.files, value };
  return value;
}

function sameFileMap(a: RecipeInput['files'], b: RecipeInput['files']): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [key, value] of a) {
    const other = b.get(key);
    if (other === undefined) {
      return false;
    }
    if (typeof value === 'string' || typeof other === 'string') {
      if (value !== other) {
        return false;
      }
      continue;
    }
    if (value.byteLength !== other.byteLength || value.some((byte, index) => byte !== other[index])) {
      return false;
    }
  }
  return true;
}

function getCachedPreview(key: string) {
  const entry = PreviewCache.get(key);
  if (!entry) {
    return undefined;
  }
  PreviewCache.delete(key);
  PreviewCache.set(key, entry);
  return entry;
}

function setCachedPreview(
  key: string,
  entry: { readonly rgba: Uint8ClampedArray<ArrayBuffer>; readonly warnings: ReadonlyArray<string> },
) {
  if (entry.rgba.byteLength > MaxPreviewCacheBytes) {
    return;
  }
  if (PreviewCache.has(key)) {
    return;
  }
  PreviewCache.set(key, { ...entry, rgba: entry.rgba.slice() });
  previewCacheBytes += entry.rgba.byteLength;
  for (const [oldest, cached] of PreviewCache) {
    if (previewCacheBytes <= MaxPreviewCacheBytes) {
      break;
    }
    previewCacheBytes -= cached.rgba.byteLength;
    PreviewCache.delete(oldest);
  }
}

/** Clips straight RGBA pixels in-place to an antialiased circle of diameter `size`. */
function applyCircleMaskInPlace(data: Uint8ClampedArray, size: number) {
  const radius = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x + 0.5 - radius, y + 0.5 - radius);
      const coverage = Math.min(1, Math.max(0, radius - distance + 0.5));
      const alphaIndex = (y * size + x) * 4 + 3;
      data[alphaIndex] = Math.round((data[alphaIndex] ?? 0) * coverage);
    }
  }
}
