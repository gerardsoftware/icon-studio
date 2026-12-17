// The studio's handle on the render worker. The worker renders; this thread serves it a canvas rasterizer and
// coalesces previews. Let the current frame finish and keep only the newest edit waiting for the worker.

import { createBrowserRasterizer, serveRasterizer } from '@icon-studio/core/browser';
import type { IconConfigV1, TargetName } from '@icon-studio/core/browser';

import { previewSettingsKey } from '#engine/assignments';
import { isEngineResponse } from '#engine/protocol';
import type {
  EngineRequest,
  EngineResponse,
  ExportResult,
  PlatformGridResult,
  PreviewTarget,
  PreviewRequest,
  PreviewResult,
  RecipeInput,
} from '#engine/protocol';
import { renderConfigText } from '#studio/state';
import type { FileContent } from '#studio/state';

export interface StudioEngine {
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

type StudioWorker = Pick<Worker, 'terminate' | 'postMessage' | 'addEventListener' | 'removeEventListener'>;

export function createStudioEngine(
  onFatal?: () => void,
  worker: StudioWorker = new Worker(new URL('./render.worker.ts', import.meta.url), {
    type: 'module',
    name: 'icon-render',
  }),
): StudioEngine {
  const stopRasterizer = serveRasterizer(worker, createBrowserRasterizer());
  const pending = new Map<number, PendingRequest>();
  let nextId = 1;
  let gridFiles: RecipeInput['files'] | undefined;
  let gridRecipe: string | undefined;
  const grid = new Map<PreviewTarget, { key: string; result: Promise<PlatformGridResult> }>();
  let inflightPreview: number | null = null;
  let queuedPreview: QueuedPreview | null = null;
  let closedError: Error | null = null;

  const failAll = (error: Error, notifyFatal: boolean) => {
    if (closedError !== null) {
      return;
    }
    closedError = error;
    stopRasterizer();
    worker.terminate();
    inflightPreview = null;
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

  const send = (request: EngineRequest) =>
    new Promise<EngineResponse>((resolve, reject) => {
      if (closedError !== null) {
        reject(closedError);
        return;
      }
      pending.set(request.id, { resolve, reject });
      try {
        worker.postMessage(request);
      } catch (error: unknown) {
        pending.delete(request.id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });

  const startPreview = async (preview: QueuedPreview) => {
    const id = nextId++;
    inflightPreview = id;
    try {
      const response = await send({
        kind: 'preview',
        id,
        input: toInput(preview.config, preview.files),
        request: preview.request,
      });
      inflightPreview = null;
      settlePreview(preview, response);
    } catch (error: unknown) {
      inflightPreview = null;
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
    renderPreview: (config, files, request) =>
      new Promise<PreviewResult>((resolve, reject) => {
        if (closedError !== null) {
          reject(closedError);
          return;
        }
        const preview = { config, files, request, resolve, reject };
        if (inflightPreview === null) {
          void startPreview(preview);
          return;
        }
        queuedPreview?.reject(new SupersededError());
        queuedPreview = preview;
      }),

    renderThumbnail: async (config, files, size) => {
      const response = await send({
        kind: 'preview',
        id: nextId++,
        input: toInput(config, files),
        request: { size, enclosure: 'squircle', circleMask: false },
      });
      if (response.kind !== 'preview') {
        throw toError(response);
      }
      return response.value;
    },

    renderPlatformGrid: (config, files, target) => {
      // A switch or slider in one platform panel leaves other platforms' packaged files unchanged.
      const shared = renderConfigText({
        ...config,
        targets: undefined,
        output: undefined,
        variants: undefined,
        dark: undefined,
        monoLayers: undefined,
        androidThemed: undefined,
      });
      if (gridRecipe !== shared || gridFiles !== files) {
        grid.clear();
        gridRecipe = shared;
        gridFiles = files;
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
        const response = await send({ kind: 'platforms', id: nextId++, input: toInput(config, files), target });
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
      const response = await send({ kind: 'export', id: nextId++, input: toInput(config, files), targets });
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

function toInput(config: IconConfigV1, files: ReadonlyMap<string, FileContent>): RecipeInput {
  return { recipe: renderConfigText(config), files };
}

/**
 * An engine that spawns its worker on first use, and again after `dispose`. A component can then hold one from
 * its first render: the prerendered shell never touches `Worker`, and Strict Mode's remount gets a fresh worker.
 */
export function createLazyStudioEngine(): StudioEngine {
  // Packaging at full resolution can take seconds. Keep live edits responsive when leaving the Build tab during packaging.
  const workers = new Map<'studio' | 'packaging', StudioEngine>();
  function get(kind: 'studio' | 'packaging') {
    const current = workers.get(kind);
    if (current) {
      return current;
    }
    const engine = createStudioEngine(() => workers.delete(kind));
    workers.set(kind, engine);
    return engine;
  }
  return {
    renderPreview: (config, files, request) => get('studio').renderPreview(config, files, request),
    renderThumbnail: (config, files, size) => get('studio').renderThumbnail(config, files, size),
    renderPlatformGrid: (config, files, target) => get('packaging').renderPlatformGrid(config, files, target),
    buildExportZip: (config, files, targets) => get('packaging').buildExportZip(config, files, targets),
    dispose: () => {
      for (const engine of workers.values()) {
        engine.dispose();
      }
      workers.clear();
    },
  };
}
