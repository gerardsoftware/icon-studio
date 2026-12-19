import { describe, expect, it, vi } from 'vite-plus/test';

import type { EngineRequest, EngineResponse, PreviewRequest, PreviewResult } from '#engine/protocol';
import { SupersededError, createLazyStudioEngine, createStudioEngine } from '#engine/studio-engine';
import { DefaultPreset } from '#presets/presets';
import type { FileContent } from '#studio/state';

class PreviewWorker extends EventTarget {
  readonly requests: Array<EngineRequest> = [];
  failNextPostMessage = false;

  postMessage(request: EngineRequest) {
    if (this.failNextPostMessage) {
      this.failNextPostMessage = false;
      throw new Error('Clone failed');
    }
    this.requests.push(request);
  }

  complete(index: number, byte: number) {
    const request = this.requests[index];
    if (request?.kind !== 'preview') {
      throw new Error('Expected a preview request');
    }
    this.dispatchEvent(
      new MessageEvent<EngineResponse>('message', {
        data: {
          kind: 'preview',
          id: request.id,
          value: {
            rgba: new Uint8ClampedArray([byte]),
            size: request.request.size,
            cached: false,
            durationMs: 0,
            warnings: [],
          },
        },
      }),
    );
  }

  completeGrid(index: number) {
    const request = this.requests[index];
    if (request?.kind !== 'platforms') {
      throw new Error('Expected a platform request');
    }
    this.dispatchEvent(
      new MessageEvent<EngineResponse>('message', {
        data: { kind: 'platforms', id: request.id, value: { tiles: [], durationMs: 0 } },
      }),
    );
  }

  terminate() {}
}

function trackWorkers() {
  const workers: Array<PreviewWorker> = [];
  vi.stubGlobal(
    'Worker',
    class extends PreviewWorker {
      constructor() {
        super();
        workers.push(this);
      }
    },
  );
  return workers;
}

describe('Studio preview queue', () => {
  it('hands an idle preview worker to the ZIP and keeps new edits independent', async () => {
    const workers = trackWorkers();
    const engine = createLazyStudioEngine();
    const files = new Map(Object.entries(DefaultPreset.files));
    try {
      const first = engine.renderThumbnail(DefaultPreset.config, files, 128);
      const worker = workers[0]!;
      worker.complete(0, 7);
      await first;
      const zip = engine.buildExportZip(DefaultPreset.config, files, ['pwa']);
      expect(workers).toHaveLength(1);
      const next = engine.renderThumbnail(DefaultPreset.config, files, 128);
      expect(workers).toHaveLength(2);
      workers[1]!.complete(0, 8);
      await next;
      const request = worker.requests[1]!;
      expect(request.kind).toBe('export');
      worker.dispatchEvent(new MessageEvent('message', { data: { kind: 'export', id: request.id, value: {} } }));
      await zip;
    } finally {
      engine.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('does not hand off a worker with an unfinished thumbnail', async () => {
    const workers = trackWorkers();
    const engine = createLazyStudioEngine();
    const files = new Map(Object.entries(DefaultPreset.files));
    try {
      const thumbnail = engine.renderThumbnail(DefaultPreset.config, files, 128);
      const zip = engine.buildExportZip(DefaultPreset.config, files, ['pwa']);
      expect(workers).toHaveLength(2);
      const worker = workers[1]!;
      const request = worker.requests[0]!;
      worker.dispatchEvent(new MessageEvent('message', { data: { kind: 'export', id: request.id, value: {} } }));
      await zip;
      workers[0]!.complete(0, 8);
      await thumbnail;
    } finally {
      engine.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('releases the ZIP worker only after concurrent grid work finishes', async () => {
    const workers = trackWorkers();
    const engine = createLazyStudioEngine();
    const files = new Map(Object.entries(DefaultPreset.files));
    try {
      const grid = engine.renderPlatformGrid(DefaultPreset.config, files, 'pwa');
      const zip = engine.buildExportZip(DefaultPreset.config, files, ['pwa']);
      const worker = workers[0]!;
      const terminated = vi.spyOn(worker, 'terminate');
      const request = worker.requests.find((entry) => entry.kind === 'export')!;
      worker.dispatchEvent(new MessageEvent('message', { data: { kind: 'export', id: request.id, value: {} } }));
      await zip;
      expect(terminated).not.toHaveBeenCalled();
      worker.completeGrid(0);
      await grid;
      expect(terminated).toHaveBeenCalledOnce();
      const next = engine.renderPlatformGrid(DefaultPreset.config, files, 'pwa');
      expect(workers).toHaveLength(2);
      workers[1]!.completeGrid(0);
      await next;
    } finally {
      engine.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('repackages only previews assigned to the edited variant', async () => {
    const worker = new PreviewWorker();
    const engine = createStudioEngine(undefined, worker);
    const files = new Map(Object.entries(DefaultPreset.files));
    function render(hue: number) {
      const config = {
        ...DefaultPreset.config,
        variants: { accent: { name: 'Accent', design: { recipe: { background: { hue } } } } },
        targets: { pwa: { appleTouch: 'accent' }, web: {} },
        output: { exports: [{ file: 'accent.svg', variant: 'accent' }] },
      };
      const targets = ['web', 'pwa', 'custom'] as const;
      return Promise.all(targets.map((target) => engine.renderPlatformGrid(config, files, target)));
    }
    try {
      const initial = render(60);
      for (const index of [0, 1, 2]) {
        worker.completeGrid(index);
      }
      await initial;
      const next = render(90);
      await expect.poll(() => worker.requests.slice(3)).toMatchObject([{ target: 'pwa' }, { target: 'custom' }]);
      worker.completeGrid(3);
      worker.completeGrid(4);
      await next;
    } finally {
      engine.dispose();
    }
  });

  it('packages only the most recent Android scale while the previous build finishes', async () => {
    const worker = new PreviewWorker();
    const engine = createStudioEngine(undefined, worker);
    const files = new Map(Object.entries(DefaultPreset.files));
    const draw = (foregroundScale: number) =>
      engine.renderPlatformGrid(
        { ...DefaultPreset.config, targets: { android: { foregroundScale } } },
        files,
        'android',
      );

    try {
      const first = draw(1);
      const skipped = draw(1.01);
      const last = draw(1.09);
      expect(worker.requests).toHaveLength(1);
      worker.completeGrid(0);
      await first;
      await expect(skipped).rejects.toBeInstanceOf(SupersededError);
      expect(worker.requests).toHaveLength(2);
      expect(worker.requests[1]).toMatchObject({
        kind: 'platforms',
        target: 'android',
        input: {
          files: { mode: 'reuse', id: 1 },
          recipe: { mode: 'set', text: expect.stringContaining('"foregroundScale":1.09') },
        },
      });
      worker.completeGrid(1);
      await expect(last).resolves.toMatchObject({ tiles: [] });
      await draw(1.09);
      expect(worker.requests).toHaveLength(2);
    } finally {
      engine.dispose();
    }
  });

  it('renders preset thumbnails without replacing a pending canvas edit', async () => {
    const worker = new PreviewWorker();
    const engine = createStudioEngine(undefined, worker);
    const files = new Map(Object.entries(DefaultPreset.files));
    const draw = (size: number) =>
      engine.renderPreview(DefaultPreset.config, files, { size, enclosure: 'squircle', circleMask: false });
    try {
      const first = draw(448);
      const edit = draw(896);
      const thumbnail = engine.renderThumbnail(DefaultPreset.config, files, 128);
      worker.complete(1, 1);
      await expect(thumbnail).resolves.toMatchObject({ size: 128 });
      worker.complete(0, 2);
      await expect(first).resolves.toMatchObject({ size: 448 });
      worker.complete(2, 3);
      await expect(edit).resolves.toMatchObject({ size: 896 });
    } finally {
      engine.dispose();
    }
  });

  it('delivers the in-flight frame during a burst and renders the latest edit next', async () => {
    const worker = new PreviewWorker();
    const engine = createStudioEngine(undefined, worker);
    const files = new Map(Object.entries(DefaultPreset.files));
    const draw = (enclosure: PreviewRequest['enclosure']): Promise<PreviewResult> =>
      engine.renderPreview(DefaultPreset.config, files, {
        enclosure,
        size: 448,
        circleMask: false,
      });
    try {
      const first = draw('squircle');
      const skipped = draw('square');
      const last = draw('transparent');
      await expect(skipped).rejects.toBeInstanceOf(SupersededError);
      expect(worker.requests.map((request) => request.kind)).toEqual(['preview']);

      worker.complete(0, 1);
      await expect(first).resolves.toMatchObject({ rgba: Uint8ClampedArray.of(1) });
      expect(worker.requests[1]).toMatchObject({
        kind: 'preview',
        request: { enclosure: 'transparent' },
        input: { files: { mode: 'reuse', id: 1 }, recipe: { mode: 'reuse', id: 1 } },
      });
      worker.complete(1, 3);
      await expect(last).resolves.toMatchObject({ rgba: Uint8ClampedArray.of(3) });
    } finally {
      engine.dispose();
    }
  });

  it('reuses synced files and patches only changed assets instead of re-sending full file maps', async () => {
    const worker = new PreviewWorker();
    const engine = createStudioEngine(undefined, worker);
    const heavyPng = new Uint8Array(64 * 1024).fill(7);
    const svgA = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64"/></svg>';
    const svgB =
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="24"/></svg>';
    const files1 = new Map<string, FileContent>([
      ['photo.png', heavyPng],
      ['art.svg', svgA],
      ['extra.svg', svgA],
    ]);
    const files1Clone = new Map<string, FileContent>([
      ['photo.png', heavyPng],
      ['art.svg', svgA],
      ['extra.svg', svgA],
    ]);
    const files2 = new Map<string, FileContent>([
      ['photo.png', heavyPng],
      ['art.svg', svgB],
      ['extra.svg', svgA],
    ]);
    const files3 = new Map<string, FileContent>([
      ['photo.png', heavyPng],
      ['art.svg', svgB],
    ]);
    const unrelated = new Map<string, FileContent>([['other.svg', svgB]]);

    try {
      const r0 = engine.renderThumbnail(DefaultPreset.config, files1, 64);
      worker.complete(0, 1);
      await r0;
      expect(worker.requests[0]?.input).toMatchObject({
        files: { mode: 'replace', id: 1 },
        recipe: { mode: 'set', id: 1 },
      });

      // Distinct Map instance with identical entries reuses synced ID 1.
      const r1 = engine.renderThumbnail(DefaultPreset.config, files1Clone, 128);
      worker.complete(1, 2);
      await r1;
      expect(worker.requests[1]?.input).toMatchObject({
        files: { mode: 'reuse', id: 1 },
        recipe: { mode: 'reuse', id: 1 },
      });

      // Editing one SVG sends only that SVG as a patch, leaving heavyPng untouched.
      const r2 = engine.renderThumbnail(DefaultPreset.config, files2, 64);
      worker.complete(2, 3);
      await r2;
      expect(worker.requests[2]?.input.files).toEqual({
        mode: 'patch',
        id: 2,
        baseId: 1,
        set: [['art.svg', svgB]],
        remove: [],
      });

      // Removing one file sends only its removed key.
      const r3 = engine.renderThumbnail(DefaultPreset.config, files3, 64);
      worker.complete(3, 4);
      await r3;
      expect(worker.requests[3]?.input.files).toEqual({
        mode: 'patch',
        id: 3,
        baseId: 2,
        set: [],
        remove: ['extra.svg'],
      });

      // Unrelated file set falls back to replace.
      const r4 = engine.renderThumbnail(DefaultPreset.config, unrelated, 64);
      worker.complete(4, 5);
      await r4;
      expect(worker.requests[4]?.input.files).toMatchObject({ mode: 'replace', id: 4 });
    } finally {
      engine.dispose();
    }
  });

  it('keeps sync tables consistent when postMessage throws synchronously', async () => {
    const worker = new PreviewWorker();
    const engine = createStudioEngine(undefined, worker);
    const files = new Map(Object.entries(DefaultPreset.files));
    try {
      worker.failNextPostMessage = true;
      await expect(engine.renderThumbnail(DefaultPreset.config, files, 64)).rejects.toThrow('Clone failed');

      // Retry must still send full replace/set because the failed send never reached the worker.
      const retry = engine.renderThumbnail(DefaultPreset.config, files, 64);
      worker.complete(0, 9);
      await expect(retry).resolves.toMatchObject({ rgba: Uint8ClampedArray.of(9) });
      expect(worker.requests[0]?.input).toMatchObject({
        files: { mode: 'replace', id: 1 },
        recipe: { mode: 'set', id: 1 },
      });
    } finally {
      engine.dispose();
    }
  });

  it('rejects pending and queued renders on fatal worker errors and notifies onFatal once', async () => {
    const worker = new PreviewWorker();
    const onFatal = vi.fn();
    const engine = createStudioEngine(onFatal, worker);
    const files = new Map(Object.entries(DefaultPreset.files));
    const inflight = engine.renderPreview(DefaultPreset.config, files, {
      size: 256,
      enclosure: 'squircle',
      circleMask: false,
    });
    const queued = engine.renderPreview(DefaultPreset.config, files, {
      size: 512,
      enclosure: 'squircle',
      circleMask: false,
    });

    worker.dispatchEvent(new ErrorEvent('error', { message: 'WASM OOM' }));
    await expect(inflight).rejects.toThrow('WASM OOM');
    await expect(queued).rejects.toThrow('WASM OOM');
    expect(onFatal).toHaveBeenCalledTimes(1);

    // Subsequent calls after a fatal error reject immediately with the same error.
    await expect(engine.renderThumbnail(DefaultPreset.config, files, 64)).rejects.toThrow('WASM OOM');
    engine.dispose();
    expect(onFatal).toHaveBeenCalledTimes(1);
  });
});
