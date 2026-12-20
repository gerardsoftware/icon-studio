// The studio's handle on the render worker. The worker renders directly with Skia; this thread coalesces live
// previews and keeps synced file/recipe tables in lockstep so edits avoid repeated full transfers.

import type { IconConfigV1, TargetName } from '@icon-studio/core/browser';

import { previewSettingsKey } from '#engine/assignments';
import { DiscardDraft, isEngineResponse, MaxArtworkSize } from '#engine/protocol';
import type {
  ArtworkRequest,
  EngineRequest,
  EngineResponse,
  ExportResult,
  PlatformGridResult,
  PreviewRequest,
  PreviewResult,
  PreviewTarget,
  RecipeInput,
  SyncedFiles,
  SyncedRecipe,
} from '#engine/protocol';
import { renderConfigText } from '#studio/state';
import type { FileContent } from '#studio/state';

const MaxSyncedFileSets = 16;
const MaxSyncedFileBytes = 32 * 1024 * 1024;
const MaxSyncedRecipes = 32;
const MaxSyncedRecipeBytes = 4 * 1024 * 1024;
const RemovedKeyOverheadBytes = 32;

const ConfigTextCache = new WeakMap<IconConfigV1, string>();

export interface StudioEngine {
  readonly discardDraft: () => void;
  readonly paintArtwork: (svg: string, size: number) => Promise<PreviewResult>;
  /** Renders the live preview. Rejects with `SupersededError` when a newer preview replaces it. */
  readonly renderPreview: (
    config: IconConfigV1,
    files: ReadonlyMap<string, FileContent>,
    request: PreviewRequest,
  ) => Promise<PreviewResult>;
  /** Thumbnails are independent of the canvas, so a request must never supersede a queued edit. */
  readonly renderThumbnail: (
    config: IconConfigV1,
    files: ReadonlyMap<string, FileContent>,
    size: number,
  ) => Promise<PreviewResult>;
  readonly renderPlatformGrid: (
    config: IconConfigV1,
    files: ReadonlyMap<string, FileContent>,
    target: PreviewTarget,
  ) => Promise<PlatformGridResult>;
  readonly buildExportZip: (
    config: IconConfigV1,
    files: ReadonlyMap<string, FileContent>,
    targets: ReadonlyArray<TargetName>,
  ) => Promise<ExportResult>;
  readonly dispose: () => void;
}

/** A preview that a newer one replaced before it finished. Callers ignore it. */
export class SupersededError extends Error {
  constructor() {
    super('A newer preview replaced this one');
    this.name = 'SupersededError';
  }
}

/** A render the worker could not finish, with the recipe issues behind it. */
export class EngineError extends Error {
  readonly issues: Extract<EngineResponse, { readonly kind: 'error' }>['issues'];

  constructor(response: Extract<EngineResponse, { readonly kind: 'error' }>) {
    super(response.message);
    this.name = 'EngineError';
    this.issues = response.issues;
  }
}

interface QueuedPreview {
  readonly config: IconConfigV1;
  readonly files: ReadonlyMap<string, FileContent>;
  readonly request: PreviewRequest;
  readonly resolve: (result: PreviewResult) => void;
  readonly reject: (error: Error) => void;
}

interface PendingRequest {
  readonly resolve: (response: EngineResponse) => void;
  readonly reject: (error: Error) => void;
}

type RequestBody =
  | { readonly kind: 'preview'; readonly request: PreviewRequest }
  | { readonly kind: 'platforms'; readonly target: PreviewTarget }
  | { readonly kind: 'export'; readonly targets: ReadonlyArray<TargetName> };

type StudioWorker = Pick<Worker, 'terminate' | 'postMessage' | 'addEventListener' | 'removeEventListener'>;

export function createStudioEngine(
  onFatal?: () => void,
  worker: StudioWorker = new Worker(new URL('./render.worker.ts', import.meta.url), {
    type: 'module',
    name: 'icon-render',
  }),
): StudioEngine & { readonly idle: boolean } {
  const sync = createWorkerSync();
  const pending = new Map<number, PendingRequest>();
  let nextId = 1;
  let gridFiles: ReadonlyMap<string, FileContent> | undefined;
  let gridConfig: IconConfigV1 | undefined;
  let gridRecipe: string | undefined;
  const grid = new Map<PreviewTarget, { key: string; result: Promise<PlatformGridResult> }>();
  let isPreviewInflight = false;
  let queuedPreview: QueuedPreview | null = null;
  let closedError: Error | null = null;

  const failAll = (error: Error, notifyFatal: boolean) => {
    if (closedError !== null) {
      return;
    }
    closedError = error;
    worker.terminate();
    isPreviewInflight = false;
    queuedPreview?.reject(error);
    queuedPreview = null;
    for (const entry of pending.values()) {
      entry.reject(error);
    }
    pending.clear();
    if (notifyFatal) {
      onFatal?.();
    }
  };

  worker.addEventListener('message', (event: MessageEvent<unknown>) => {
    const response = event.data;
    if (!isEngineResponse(response)) {
      return;
    }
    const entry = pending.get(response.id);
    pending.delete(response.id);
    entry?.resolve(response);
  });

  worker.addEventListener('error', (event: ErrorEvent) => {
    failAll(new Error(event.message || 'Render worker failed to start'), true);
  });

  worker.addEventListener('messageerror', () => {
    failAll(new Error('Render worker returned an unreadable message'), true);
  });

  const post = (request: EngineRequest | ArtworkRequest, commit?: () => void) =>
    new Promise<EngineResponse>((resolve, reject) => {
      if (closedError !== null) {
        reject(closedError);
        return;
      }
      const { id } = request;
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage(request);
        commit?.();
      } catch (error: unknown) {
        pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });

  const send = (body: RequestBody, config: IconConfigV1, files: ReadonlyMap<string, FileContent>) => {
    const { input, commit } = sync.prepare(config, files);
    return post({ ...body, id: nextId++, input }, commit);
  };

  const startPreview = async (preview: QueuedPreview) => {
    isPreviewInflight = true;
    try {
      const response = await send({ kind: 'preview', request: preview.request }, preview.config, preview.files);
      isPreviewInflight = false;
      settlePreview(preview, response);
    } catch (error: unknown) {
      isPreviewInflight = false;
      preview.reject(error instanceof Error ? error : new Error(String(error)));
    }
    if (closedError !== null) {
      return;
    }
    const next = queuedPreview;
    queuedPreview = null;
    if (next) {
      void startPreview(next);
    }
  };

  return {
    get idle() {
      return !closedError && !pending.size && !isPreviewInflight && !queuedPreview;
    },
    discardDraft() {
      if (queuedPreview?.request.draft) {
        queuedPreview.reject(new SupersededError());
        queuedPreview = null;
      }
      if (!closedError) {
        worker.postMessage(DiscardDraft);
      }
    },
    paintArtwork: async (svg, size) => {
      if (!Number.isInteger(size) || size < 1 || size > MaxArtworkSize) {
        throw new RangeError(`Artwork size must be an integer from 1 to ${MaxArtworkSize}.`);
      }
      const response = await post({ kind: 'artwork', id: nextId++, svg, size });
      if (response.kind !== 'preview') {
        throw toError(response);
      }
      return response.value;
    },
    renderPreview: (config, files, request) =>
      new Promise<PreviewResult>((resolve, reject) => {
        if (closedError !== null) {
          reject(closedError);
          return;
        }
        const preview = { config, files, request, resolve, reject };
        if (!isPreviewInflight) {
          void startPreview(preview);
          return;
        }
        queuedPreview?.reject(new SupersededError());
        queuedPreview = preview;
      }),

    renderThumbnail: async (config, files, size) => {
      const response = await send(
        { kind: 'preview', request: { size, enclosure: 'squircle', circleMask: false } },
        config,
        files,
      );
      if (response.kind !== 'preview') {
        throw toError(response);
      }
      return response.value;
    },

    renderPlatformGrid: (config, files, target) => {
      // A switch or slider in one platform panel leaves other platforms' packaged files unchanged.
      if (gridFiles !== files) {
        grid.clear();
        gridFiles = files;
        gridConfig = config;
        gridRecipe = sharedConfigText(config);
      } else if (gridConfig !== config) {
        gridConfig = config;
        const shared = sharedConfigText(config);
        if (gridRecipe !== shared) {
          grid.clear();
          gridRecipe = shared;
        }
      }
      const key = previewSettingsKey(config, target);
      const cached = grid.get(target);
      if (cached?.key === key) {
        return cached.result;
      }
      // Packaging generates every density. Let an active build finish, then skip obsolete slider positions.
      const render = async (): Promise<PlatformGridResult> => {
        if (cached) {
          await cached.result.catch(() => undefined);
          if (grid.get(target)?.result !== result) {
            throw new SupersededError();
          }
        }
        const response = await send({ kind: 'platforms', target }, config, files);
        if (response.kind === 'platforms') {
          return response.value;
        }
        throw toError(response);
      };
      const result = render();
      grid.set(target, { key, result });
      void result.catch(() => {
        if (grid.get(target)?.result === result) {
          grid.delete(target);
        }
      });
      return result;
    },

    buildExportZip: async (config, files, targets) => {
      const response = await send({ kind: 'export', targets }, config, files);
      if (response.kind === 'export') {
        return response.value;
      }
      throw toError(response);
    },

    dispose: () => {
      failAll(new SupersededError(), false);
    },
  };
}

interface SyncPlan<T> {
  readonly update: T;
  readonly drop: ReadonlyArray<number>;
  readonly commit: () => void;
}

interface Evictions<K> {
  readonly keys: ReadonlyArray<K>;
  readonly bytes: number;
}

/**
 * Tracks file sets and serialized recipes already stored in one worker so steady-state edits reuse synced IDs
 * instead of cloning full files or recipes across `postMessage`. Mutations stage into `commit` and only apply
 * after `postMessage` succeeds, keeping both sides in strict lockstep.
 */
function createWorkerSync() {
  let nextFilesId = 1;
  let nextRecipeId = 1;
  const syncedFiles = new Map<number, { readonly files: ReadonlyMap<string, FileContent>; readonly bytes: number }>();
  const fileIds = new WeakMap<ReadonlyMap<string, FileContent>, number>();
  let syncedFileBytes = 0;

  const syncedRecipes = new Map<string, { readonly id: number; readonly bytes: number }>();
  let syncedRecipeBytes = 0;

  function planFiles(files: ReadonlyMap<string, FileContent>): SyncPlan<SyncedFiles> {
    const knownId = fileIds.get(files);
    if (knownId !== undefined) {
      const entry = syncedFiles.get(knownId);
      if (entry) {
        return {
          update: { mode: 'reuse', id: knownId },
          drop: [],
          commit: () => {
            syncedFiles.delete(knownId);
            syncedFiles.set(knownId, entry);
          },
        };
      }
    }

    let bestBase:
      | {
          readonly id: number;
          readonly set: ReadonlyArray<readonly [string, FileContent]>;
          readonly remove: ReadonlyArray<string>;
          readonly netSaved: number;
        }
      | undefined;

    for (const [id, entry] of syncedFiles) {
      const base = entry.files;
      if (base.size === files.size && hasIdenticalEntries(base, files)) {
        return {
          update: { mode: 'reuse', id },
          drop: [],
          commit: () => {
            fileIds.set(files, id);
            syncedFiles.delete(id);
            syncedFiles.set(id, entry);
          },
        };
      }
      const delta = diffFiles(base, files);
      if (delta && (!bestBase || delta.netSaved > bestBase.netSaved)) {
        bestBase = { id, ...delta };
      }
    }

    const id = nextFilesId;
    const bytes = estimateFilesBytes(files);
    const evictions = collectEvictions(syncedFiles, bytes, syncedFileBytes, MaxSyncedFileSets, MaxSyncedFileBytes);
    const update: SyncedFiles = bestBase
      ? { mode: 'patch', id, baseId: bestBase.id, set: bestBase.set, remove: bestBase.remove }
      : { mode: 'replace', id, files };

    return {
      update,
      drop: evictions.keys,
      commit: () => {
        nextFilesId = id + 1;
        for (const evictedId of evictions.keys) {
          syncedFiles.delete(evictedId);
        }
        syncedFileBytes = syncedFileBytes - evictions.bytes + bytes;
        syncedFiles.set(id, { files, bytes });
        fileIds.set(files, id);
      },
    };
  }

  function planRecipe(text: string): SyncPlan<SyncedRecipe> {
    const existing = syncedRecipes.get(text);
    if (existing) {
      return {
        update: { mode: 'reuse', id: existing.id },
        drop: [],
        commit: () => {
          syncedRecipes.delete(text);
          syncedRecipes.set(text, existing);
        },
      };
    }

    const id = nextRecipeId;
    const bytes = text.length * 2;
    const evictions = collectEvictions(syncedRecipes, bytes, syncedRecipeBytes, MaxSyncedRecipes, MaxSyncedRecipeBytes);
    const dropIds = evictions.keys.flatMap((evictedText) => {
      const entry = syncedRecipes.get(evictedText);
      return entry ? [entry.id] : [];
    });

    return {
      update: { mode: 'set', id, text },
      drop: dropIds,
      commit: () => {
        nextRecipeId = id + 1;
        for (const evictedText of evictions.keys) {
          syncedRecipes.delete(evictedText);
        }
        syncedRecipeBytes = syncedRecipeBytes - evictions.bytes + bytes;
        syncedRecipes.set(text, { id, bytes });
      },
    };
  }

  return {
    prepare(config: IconConfigV1, files: ReadonlyMap<string, FileContent>) {
      const text = getConfigText(config);
      const filePlan = planFiles(files);
      const recipePlan = planRecipe(text);
      const input: RecipeInput = {
        recipe: recipePlan.update,
        files: filePlan.update,
        ...(filePlan.drop.length > 0 && { dropFiles: filePlan.drop }),
        ...(recipePlan.drop.length > 0 && { dropRecipes: recipePlan.drop }),
      };
      return {
        input,
        commit: () => {
          filePlan.commit();
          recipePlan.commit();
        },
      };
    },
  };
}

function collectEvictions<K>(
  entries: ReadonlyMap<K, { readonly bytes: number }>,
  incomingBytes: number,
  currentBytes: number,
  maxCount: number,
  maxBytes: number,
): Evictions<K> {
  const keys: Array<K> = [];
  let droppedBytes = 0;
  let remainingCount = entries.size + 1;
  let remainingBytes = currentBytes + incomingBytes;
  for (const [key, entry] of entries) {
    if (remainingCount <= maxCount && remainingBytes <= maxBytes) {
      break;
    }
    keys.push(key);
    droppedBytes += entry.bytes;
    remainingCount -= 1;
    remainingBytes -= entry.bytes;
  }
  return { keys, bytes: droppedBytes };
}

function hasIdenticalEntries(a: ReadonlyMap<string, FileContent>, b: ReadonlyMap<string, FileContent>): boolean {
  for (const [key, value] of b) {
    if (!a.has(key) || a.get(key) !== value) {
      return false;
    }
  }
  return true;
}

function diffFiles(
  base: ReadonlyMap<string, FileContent>,
  next: ReadonlyMap<string, FileContent>,
):
  | {
      readonly set: ReadonlyArray<readonly [string, FileContent]>;
      readonly remove: ReadonlyArray<string>;
      readonly netSaved: number;
    }
  | undefined {
  const set: Array<readonly [string, FileContent]> = [];
  let reusedBytes = 0;
  let reusedCount = 0;
  for (const [key, value] of next) {
    if (base.has(key) && base.get(key) === value) {
      reusedBytes += estimateContentBytes(value);
      reusedCount += 1;
    } else {
      set.push([key, value]);
    }
  }
  if (reusedCount === 0) {
    return undefined;
  }
  const remove: Array<string> = [];
  for (const key of base.keys()) {
    if (!next.has(key)) {
      remove.push(key);
    }
  }
  const netSaved = reusedBytes - remove.length * RemovedKeyOverheadBytes;
  if (netSaved <= 0) {
    return undefined;
  }
  return { set, remove, netSaved };
}

function estimateFilesBytes(files: ReadonlyMap<string, FileContent>): number {
  let total = 0;
  for (const [key, value] of files) {
    total += key.length * 2 + estimateContentBytes(value);
  }
  return total;
}

function estimateContentBytes(content: FileContent): number {
  return typeof content === 'string' ? content.length * 2 : content.byteLength;
}

function getConfigText(config: IconConfigV1): string {
  const cached = ConfigTextCache.get(config);
  if (cached !== undefined) {
    return cached;
  }
  const text = renderConfigText(config);
  ConfigTextCache.set(config, text);
  return text;
}

function sharedConfigText(config: IconConfigV1): string {
  return renderConfigText({
    ...config,
    targets: undefined,
    output: undefined,
    variants: undefined,
    dark: undefined,
    monoLayers: undefined,
    androidThemed: undefined,
  });
}

function settlePreview(preview: QueuedPreview, response: EngineResponse) {
  if (response.kind === 'preview') {
    preview.resolve(response.value);
    return;
  }
  preview.reject(toError(response));
}

function toError(response: EngineResponse): Error {
  switch (response.kind) {
    case 'error': {
      return new EngineError(response);
    }
    case 'preview':
    case 'platforms':
    case 'export': {
      return new Error(`Unexpected ${response.kind} response`);
    }
  }
}

/**
 * An engine that spawns its worker on first use, and again after `dispose`. A component can then hold one from
 * its first render: the prerendered shell never touches `Worker`, and Strict Mode's remount gets a fresh worker.
 */
export function createLazyStudioEngine(): StudioEngine {
  // Packaging at full resolution can take seconds. Keep live edits responsive when leaving the Build tab during packaging.
  const workers = new Map<'studio' | 'packaging', ReturnType<typeof createStudioEngine>>();
  // A ZIP can leave a full-resolution WASM heap behind. Retire that worker
  // after all overlapping grid requests and exports have drained.
  const batches = new WeakMap<StudioEngine, { pending: number; retire: boolean }>();
  async function packageJob<T>(run: (engine: StudioEngine) => Promise<T>, retire = false) {
    // Hand off a warm, idle runtime exclusively to the ZIP. Any edit during
    // packaging gets a new worker without waiting for the build.
    const studio = workers.get('studio');
    if (retire && studio?.idle && !workers.has('packaging')) {
      workers.delete('studio');
      workers.set('packaging', studio);
    }
    const engine = get('packaging');
    const batch = batches.get(engine) ?? { pending: 0, retire: false };
    batches.set(engine, batch);
    batch.pending++;
    batch.retire ||= retire;
    try {
      return await run(engine);
    } finally {
      batch.pending--;
      if (!batch.pending && batch.retire && workers.get('packaging') === engine) {
        workers.delete('packaging');
        engine.dispose();
      }
    }
  }
  function get(kind: 'studio' | 'packaging') {
    const current = workers.get(kind);
    if (current) {
      return current;
    }
    const engine = createStudioEngine(() => {
      for (const [role, currentEngine] of workers) {
        if (currentEngine === engine) {
          workers.delete(role);
        }
      }
    });
    workers.set(kind, engine);
    return engine;
  }
  return {
    discardDraft: () => workers.get('studio')?.discardDraft(),
    paintArtwork: (svg, size) => get('studio').paintArtwork(svg, size),
    renderPreview: (config, files, request) => get('studio').renderPreview(config, files, request),
    renderThumbnail: (config, files, size) => get('studio').renderThumbnail(config, files, size),
    renderPlatformGrid: (config, files, target) =>
      packageJob((engine) => engine.renderPlatformGrid(config, files, target)),
    buildExportZip: (config, files, targets) =>
      packageJob((engine) => engine.buildExportZip(config, files, targets), true),
    dispose: () => {
      for (const engine of workers.values()) {
        engine.dispose();
      }
      workers.clear();
    },
  };
}
