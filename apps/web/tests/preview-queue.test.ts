import { describe, expect, it } from 'vite-plus/test';

import type { EngineRequest, EngineResponse, PreviewRequest, PreviewResult } from '#engine/protocol';
import { SupersededError, createStudioEngine } from '#engine/studio-engine';
import { DefaultPreset } from '#presets/presets';

class PreviewWorker extends EventTarget {
  readonly requests: Array<EngineRequest> = [];

  postMessage(request: EngineRequest) {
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

describe('Studio preview queue', () => {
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
        input: { recipe: expect.stringContaining('"foregroundScale":1.09') },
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
      expect(worker.requests[1]).toMatchObject({ kind: 'preview', request: { enclosure: 'transparent' } });
      worker.complete(1, 3);
      await expect(last).resolves.toMatchObject({ rgba: Uint8ClampedArray.of(3) });
    } finally {
      engine.dispose();
    }
  });
});
