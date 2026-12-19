// Shared Skia render worker: serves live previews, thumbnails, platform packaging, and export ZIPs directly without
// DOM rasterizer round trips.
import wasmUrl from '@open-pencil/canvaskit/dist/canvaskit.wasm?url';
import {
  DefaultRenderer,
  applyCircleMaskInPlace,
  buildIconsInMemory,
  configureSkia,
  createBrowserImageEngine,
  createBrowserRasterizer,
  createPixelImageEngine,
  createPreviewRenderer,
  createRendererSession,
  deriveRenderVariant,
  isFallbackWarning,
  packageIcons,
  resolveRecipeFromMemory,
} from '@icon-studio/core/browser';
import type { IconRenderer, ImageEngine, ResolvedRecipe } from '@icon-studio/core/browser';
import { Effect } from 'effect';

import { customTiles, platformTiles } from '#engine/platform-tiles';
import { describeError, DiscardDraft, isArtworkRequest, isEngineRequest, MinPreviewSize } from '#engine/protocol';
import type {
  ArtworkRequest,
  EngineRequest,
  EngineResponse,
  ExportResult,
  PlatformGridResult,
  PreviewResult,
  PreviewTarget,
  RecipeInput,
  SyncedFiles,
  SyncedRecipe,
} from '#engine/protocol';
import type { FileContent } from '#studio/state';

export interface MessagePortLike {
  postMessage(message: unknown, transfer?: ReadonlyArray<unknown>): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener?(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
  /** `MessagePort`s queue messages until started; workers and `self` have no `start`. */
  start?(): void;
}

const MaxRendersPerSession = 240;
const MaxPreviewCacheBytes = 12 * 1024 * 1024;
const MaxResolvedCache = 4;
const Encoder = new TextEncoder();

export interface RenderWorkerOptions {
  readonly engine?: ImageEngine;
  readonly renderer?: IconRenderer;
  readonly maxRendersPerSession?: number;
}

interface ResolvedInput {
  readonly recipeId: number;
  readonly recipeText: string;
  readonly filesId: number;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

interface CachedPreview {
  readonly slot: string | undefined;
  readonly rgba: Uint8ClampedArray<ArrayBuffer>;
  readonly warnings: ReadonlyArray<string>;
}

interface InflightPreview {
  readonly promise: Promise<CachedPreview>;
  waiters: number;
}

const GlobalScope: unknown = globalThis;
if (isMessagePort(GlobalScope) && !('document' in GlobalScope)) {
  configureSkia(wasmUrl);
  attachRenderWorker(GlobalScope);
}

/** Attaches the render worker message handler to `scope`. Returns a function that detaches it. */
export function attachRenderWorker(scope: MessagePortLike, options: RenderWorkerOptions = {}): () => void {
  const engine = options.engine ?? createBrowserImageEngine();
  const previewEngine = options.engine ?? createPixelImageEngine(createBrowserRasterizer());
  const renderer = options.renderer ?? DefaultRenderer;
  const maxRendersPerSession = options.maxRendersPerSession ?? MaxRendersPerSession;
  let renderPreviewPixels = createPreviewRenderer(previewEngine, renderer);
  let renderDraft: typeof renderPreviewPixels | undefined;

  let session = createRendererSession(engine, renderer);
  let renders = 0;

  const syncedFiles = new Map<number, ReadonlyMap<string, Uint8Array>>();
  const syncedRecipes = new Map<number, string>();
  const resolvedCache = new Map<string, Promise<ResolvedRecipe>>();
  const previewCache = new Map<string, CachedPreview>();
  const inflightPreviews = new Map<string, InflightPreview>();
  let previewCacheBytes = 0;

  function post(response: EngineResponse, transfer: ReadonlyArray<ArrayBufferLike>) {
    scope.postMessage(response, transfer);
  }

  function getSession() {
    renders += 1;
    if (renders > maxRendersPerSession) {
      session.clearCache?.();
      session = createRendererSession(engine, renderer);
      renders = 1;
    }
    return session;
  }

  /**
   * Synchronously applies synced file/recipe updates in strict message arrival order before any `await`,
   * capturing immutable references for this request so later updates or evictions cannot disturb in-flight work.
   */
  function ingestInput(input: RecipeInput): ResolvedInput {
    const files = applyFiles(input.files);
    const recipeText = applyRecipe(input.recipe);
    if (input.dropFiles) {
      for (const id of input.dropFiles) {
        syncedFiles.delete(id);
        purgeResolvedForFiles(id);
      }
    }
    if (input.dropRecipes) {
      for (const id of input.dropRecipes) {
        syncedRecipes.delete(id);
        purgeResolvedForRecipe(id);
      }
    }
    return { recipeId: input.recipe.id, recipeText, filesId: input.files.id, files };
  }

  function applyFiles(update: SyncedFiles): ReadonlyMap<string, Uint8Array> {
    switch (update.mode) {
      case 'reuse': {
        const existing = syncedFiles.get(update.id);
        if (!existing) {
          throw new Error(`Missing synced file set ${update.id}`);
        }
        return existing;
      }
      case 'replace': {
        const encoded = new Map<string, Uint8Array>();
        for (const [key, content] of update.files) {
          encoded.set(key, encodeFileContent(content));
        }
        syncedFiles.set(update.id, encoded);
        return encoded;
      }
      case 'patch': {
        const base = syncedFiles.get(update.baseId);
        if (!base) {
          throw new Error(`Missing base file set ${update.baseId}`);
        }
        const next = new Map(base);
        for (const key of update.remove) {
          next.delete(key);
        }
        for (const [key, content] of update.set) {
          next.set(key, encodeFileContent(content));
        }
        syncedFiles.set(update.id, next);
        return next;
      }
    }
  }

  function applyRecipe(update: SyncedRecipe): string {
    switch (update.mode) {
      case 'reuse': {
        const existing = syncedRecipes.get(update.id);
        if (existing === undefined) {
          throw new Error(`Missing synced recipe ${update.id}`);
        }
        return existing;
      }
      case 'set': {
        syncedRecipes.set(update.id, update.text);
        return update.text;
      }
    }
  }

  function purgeResolvedForFiles(filesId: number) {
    const suffix = `:${filesId}`;
    for (const key of resolvedCache.keys()) {
      if (key.endsWith(suffix)) {
        resolvedCache.delete(key);
      }
    }
  }

  function purgeResolvedForRecipe(recipeId: number) {
    const prefix = `${recipeId}:`;
    for (const key of resolvedCache.keys()) {
      if (key.startsWith(prefix)) {
        resolvedCache.delete(key);
      }
    }
  }

  function resolve(input: ResolvedInput): Promise<ResolvedRecipe> {
    const key = `${input.recipeId}:${input.filesId}`;
    const existing = resolvedCache.get(key);
    if (existing) {
      resolvedCache.delete(key);
      resolvedCache.set(key, existing);
      return existing;
    }
    const pending = Effect.runPromise(resolveRecipeFromMemory(input.recipeText, input.files)).catch(
      (error: unknown) => {
        if (resolvedCache.get(key) === pending) {
          resolvedCache.delete(key);
        }
        throw error;
      },
    );
    resolvedCache.set(key, pending);
    if (resolvedCache.size > MaxResolvedCache) {
      const oldest = resolvedCache.keys().next();
      if (!oldest.done) {
        resolvedCache.delete(oldest.value);
      }
    }
    return pending;
  }

  function takeSlot(slot: string) {
    for (const [key, entry] of previewCache) {
      if (entry.slot === slot) {
        previewCache.delete(key);
        previewCacheBytes -= entry.rgba.byteLength;
        return entry.rgba;
      }
    }
  }

  function getCachedPreview(key: string) {
    const entry = previewCache.get(key);
    if (!entry) {
      return undefined;
    }
    previewCache.delete(key);
    previewCache.set(key, entry);
    return entry;
  }

  function setCachedPreview(key: string, entry: CachedPreview, draft = false) {
    if (entry.rgba.byteLength > MaxPreviewCacheBytes) {
      return;
    }
    const existing = previewCache.get(key);
    if (existing) {
      previewCache.delete(key);
      previewCache.set(key, existing);
      return;
    }
    // Keep one canvas frame per view. Small gallery thumbnails can still
    // share a size, so they remain in the byte-bounded LRU.
    let storage = entry.slot ? takeSlot(entry.slot) : undefined;
    // A large draft must not evict the frame needed to cancel the gesture.
    if (draft && previewCacheBytes + entry.rgba.byteLength > MaxPreviewCacheBytes) {
      return;
    }
    // The original belongs to the response and may be transferred or read by
    // concurrent waiters. Only overwrite pixels privately owned by this cache.
    if (storage && storage.length === entry.rgba.length) {
      storage.set(entry.rgba);
    } else {
      storage = entry.rgba.slice();
    }
    previewCache.set(key, { ...entry, rgba: storage });
    previewCacheBytes += entry.rgba.byteLength;
    for (const [oldest, cached] of previewCache) {
      if (previewCacheBytes <= MaxPreviewCacheBytes) {
        break;
      }
      previewCacheBytes -= cached.rgba.byteLength;
      previewCache.delete(oldest);
    }
  }

  /** Renders the live studio preview directly at `size` (skipping 1024px supersampling and PNG compression). */
  async function renderPreview(
    input: ResolvedInput,
    previewRequest: Extract<EngineRequest, { readonly kind: 'preview' }>['request'],
  ): Promise<PreviewResult> {
    const started = performance.now();
    const { size, enclosure, draft } = previewRequest;
    if (!draft && size >= MinPreviewSize) {
      renderDraft = undefined;
    }
    // Capture before resolving. A discard arriving during the await must not
    // let an older request repopulate the worker's draft renderer.
    const render = draft ? (renderDraft ??= createPreviewRenderer(previewEngine, renderer)) : renderPreviewPixels;
    const resolved = await resolve(input);
    const variant = deriveRenderVariant(resolved, { size, enclosure, design: 'default' });
    // A clear background can override the requested circle. Only skip the
    // extra launcher mask when core clips the resolved enclosure itself.
    const circleMask = previewRequest.circleMask && variant.enclosure !== 'circle';
    const cacheKey = `${variant.variantKey}:${circleMask}`;
    const slot = size >= MinPreviewSize ? JSON.stringify([size, enclosure, circleMask, !!draft]) : undefined;
    // Repeated snapped positions can reuse the same pixels. Never write a
    // late result back after its renderer has been discarded.
    function remember(entry: CachedPreview) {
      if (render === (draft ? renderDraft : renderPreviewPixels)) {
        setCachedPreview(cacheKey, entry, draft);
      }
    }
    const cached = getCachedPreview(cacheKey);
    if (cached) {
      // A same-resolution release commits the cached pixels without a second render.
      if (!draft && slot && cached.slot !== slot) {
        takeSlot(slot);
        previewCache.set(cacheKey, { ...cached, slot });
      }
      return {
        rgba: cached.rgba.slice(),
        size,
        durationMs: performance.now() - started,
        cached: true,
        warnings: cached.warnings,
      };
    }

    // Derive a circle-masked preview from an already cached unmasked frame instead of re-rendering.
    if (circleMask) {
      const unmasked = getCachedPreview(`${variant.variantKey}:false`);
      if (unmasked) {
        const masked = unmasked.rgba.slice();
        applyCircleMaskInPlace(masked, size);
        const entry: CachedPreview = { slot, rgba: masked, warnings: unmasked.warnings };
        remember(entry);
        return {
          rgba: masked,
          size,
          durationMs: performance.now() - started,
          cached: true,
          warnings: unmasked.warnings,
        };
      }
    }

    const active = inflightPreviews.get(cacheKey);
    if (active) {
      active.waiters += 1;
      const entry = await active.promise;
      return {
        rgba: entry.rgba.slice(),
        size,
        durationMs: performance.now() - started,
        cached: true,
        warnings: entry.warnings,
      };
    }

    const record: InflightPreview = {
      waiters: 1,
      promise: (async () => {
        const rgba = await render(variant.recipe, variant);
        if (circleMask) {
          applyCircleMaskInPlace(rgba, size);
        }
        const entry: CachedPreview = { slot, rgba, warnings: variant.warnings };
        remember(entry);
        return entry;
      })(),
    };
    inflightPreviews.set(cacheKey, record);
    try {
      const entry = await record.promise;
      const mustClone = record.waiters > 1;
      return {
        rgba: mustClone ? entry.rgba.slice() : entry.rgba,
        size,
        durationMs: performance.now() - started,
        cached: false,
        warnings: entry.warnings,
      };
    } finally {
      if (inflightPreviews.get(cacheKey) === record) {
        inflightPreviews.delete(cacheKey);
      }
    }
  }

  async function renderPlatformGrid(input: ResolvedInput, target: PreviewTarget): Promise<PlatformGridResult> {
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

  async function buildExport(
    input: ResolvedInput,
    targets: ExportResult['manifest']['targets'],
  ): Promise<ExportResult> {
    const started = performance.now();
    const resolved = await resolve(input);
    // A former preview worker can now give up its layer and frame caches.
    if (previewCache.size && !inflightPreviews.size) {
      previewCache.clear();
      previewCacheBytes = 0;
      renderPreviewPixels = createPreviewRenderer(previewEngine, renderer);
      renderDraft = undefined;
    }
    const build = await Effect.runPromise(buildIconsInMemory({ resolved, targets, session: getSession() }));
    return {
      manifest: build.manifest,
      zip: build.zip,
      warnings: build.warnings.filter((message) => !isFallbackWarning(message)),
      files: [...build.files].map(([path, bytes]) => ({ path, bytes: bytes.byteLength })),
      durationMs: performance.now() - started,
    };
  }

  async function handle(request: EngineRequest, input: ResolvedInput): Promise<EngineResponse> {
    switch (request.kind) {
      case 'preview': {
        return { kind: 'preview', id: request.id, value: await renderPreview(input, request.request) };
      }
      case 'platforms': {
        return { kind: 'platforms', id: request.id, value: await renderPlatformGrid(input, request.target) };
      }
      case 'export': {
        return { kind: 'export', id: request.id, value: await buildExport(input, request.targets) };
      }
    }
  }

  async function respond(request: EngineRequest, input: ResolvedInput) {
    try {
      const response = await handle(request, input);
      post(response, collectTransfers(response));
    } catch (error: unknown) {
      post({ kind: 'error', id: request.id, ...describeError(error) }, []);
    }
  }

  async function paintArtwork({ id, svg, size }: ArtworkRequest) {
    try {
      const started = performance.now();
      const { data } = await previewEngine.rasterizeSvg(svg, size, size);
      const rgba = data.slice();
      const response: EngineResponse = {
        kind: 'preview',
        id,
        value: { rgba, size, cached: false, warnings: [], durationMs: performance.now() - started },
      };
      post(response, collectTransfers(response));
    } catch (error: unknown) {
      post({ kind: 'error', id, ...describeError(error) }, []);
    }
  }

  const listener = (event: { readonly data: unknown }) => {
    const request = event.data;
    if (request === DiscardDraft) {
      renderDraft = undefined;
      return;
    }
    if (isArtworkRequest(request)) {
      void paintArtwork(request);
      return;
    }
    if (!isEngineRequest(request)) {
      return;
    }
    let input: ResolvedInput;
    try {
      input = ingestInput(request.input);
    } catch (error: unknown) {
      post({ kind: 'error', id: request.id, ...describeError(error) }, []);
      return;
    }
    void respond(request, input);
  };

  scope.addEventListener('message', listener);
  scope.start?.();
  return () => {
    scope.removeEventListener?.('message', listener);
    session.clearCache?.();
  };
}

function encodeFileContent(content: FileContent): Uint8Array {
  return typeof content === 'string' ? Encoder.encode(content) : content;
}

function collectTransfers(response: EngineResponse): ReadonlyArray<ArrayBufferLike> {
  if (response.kind === 'preview' && isTransferableView(response.value.rgba)) {
    return [response.value.rgba.buffer];
  }
  if (response.kind === 'export' && isTransferableView(response.value.zip)) {
    return [response.value.zip.buffer];
  }
  return [];
}

function isTransferableView(view: ArrayBufferView): boolean {
  return (
    Object.prototype.toString.call(view.buffer) === '[object ArrayBuffer]' &&
    view.byteOffset === 0 &&
    view.byteLength === view.buffer.byteLength
  );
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
