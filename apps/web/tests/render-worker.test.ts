import { createPixelImageEngine, encodePng, readImageSize } from '@icon-studio/core/browser';
import type { IconConfigV1, IconRenderer, NativeRecipe } from '@icon-studio/core/browser';
import { describe, expect, it } from 'vite-plus/test';

import { isEngineRequest, isEngineResponse } from '#engine/protocol';
import type { EngineRequest, EngineResponse } from '#engine/protocol';
import type { MessagePortLike } from '#engine/render.worker';
import { attachRenderWorker } from '#engine/render.worker';
import { EngineError, SupersededError, createStudioEngine } from '#engine/studio-engine';
import type { FileContent } from '#studio/state';

const RedSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="#ff0000"/></svg>';
const BlueSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" fill="#0000ff"/></svg>';

function makeConfig(overrides: Partial<IconConfigV1> = {}): IconConfigV1 {
  return {
    schemaVersion: 1,
    recipe: {
      name: 'Test Icon',
      background: { colors: ['#112233', '#112233'] },
      layers: [{ name: 'Art', src: 'art.svg', layout: { x: 0, y: 0, scale: 80 } }],
    },
    targets: { web: {} },
    ...overrides,
  };
}

/** Deterministic pixel signature derived from the resolved recipe so stale caches or wrong files show up in RGBA. */
function signatureFor(recipe: NativeRecipe): number {
  const text = JSON.stringify(recipe);
  let hash = 17;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) % 251;
  }
  return hash + 1;
}

function fillRgba(size: number, channel: number): Uint8ClampedArray<ArrayBuffer> {
  const rgba = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = channel;
    rgba[i + 1] = (channel * 3) % 256;
    rgba[i + 2] = (channel * 7) % 256;
    rgba[i + 3] = 255;
  }
  return rgba;
}

/**
 * In-memory Worker <-> DedicatedWorkerGlobalScope pair using `structuredClone` with `transfer` so transferred
 * `ArrayBuffer`s genuinely detach on the sender side, matching real browser worker semantics.
 */
function isArrayBuffer(value: unknown): value is ArrayBuffer {
  return Object.prototype.toString.call(value) === '[object ArrayBuffer]';
}

function createPairedChannel() {
  const mainTarget = new EventTarget();
  const workerListeners = new Set<(event: { readonly data: unknown }) => void>();
  const sentRequests: Array<EngineRequest> = [];
  const transferredResponses: Array<{ readonly kind: EngineResponse['kind']; readonly transferCount: number }> = [];
  let terminated = false;

  const mainWorker = Object.assign(mainTarget, {
    postMessage(message: unknown) {
      if (terminated) {
        return;
      }
      if (isEngineRequest(message)) {
        sentRequests.push(message);
      }
      const cloned = structuredClone(message);
      queueMicrotask(() => {
        if (terminated) {
          return;
        }
        for (const listener of workerListeners) {
          listener({ data: cloned });
        }
      });
    },
    terminate() {
      terminated = true;
      workerListeners.clear();
    },
  });

  const workerScope: MessagePortLike = {
    postMessage(message: unknown, transfer?: ReadonlyArray<unknown>) {
      if (terminated) {
        return;
      }
      const transferList = (transfer ?? []).filter(isArrayBuffer);
      if (isEngineResponse(message)) {
        transferredResponses.push({
          kind: message.kind,
          transferCount: transferList.length,
        });
      }
      const cloned = structuredClone(message, { transfer: transferList });
      queueMicrotask(() => {
        if (!terminated) {
          mainTarget.dispatchEvent(new MessageEvent('message', { data: cloned }));
        }
      });
    },
    addEventListener(_type, listener) {
      workerListeners.add(listener);
    },
    removeEventListener(_type, listener) {
      workerListeners.delete(listener);
    },
  };

  return { mainWorker, workerScope, sentRequests, transferredResponses };
}

function createTestHarness(options: { readonly maxRendersPerSession?: number; readonly delayMs?: number } = {}) {
  const previewSizes: Array<Array<number>> = [];
  let previewRenders = 0;
  let pngRenders = 0;

  const imageEngine = createPixelImageEngine({
    async rasterizeSvg(_svg, width, height) {
      return { width, height, data: fillRgba(width, 42) };
    },
    async measureImage(bytes, mimeType) {
      return readImageSize(bytes, mimeType);
    },
  });

  const renderer: IconRenderer = {
    info: { renderer: 'test-renderer', mode: 'test' },
    async renderPng(recipe, { size }) {
      pngRenders += 1;
      return encodePng(fillRgba(size, signatureFor(recipe)), size, size);
    },
    createPreview() {
      const sizes: Array<number> = [];
      previewSizes.push(sizes);
      return async (recipe, { size }) => {
        sizes.push(size);
        previewRenders += 1;
        if (options.delayMs) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, options.delayMs);
          });
        }
        return fillRgba(size, signatureFor(recipe));
      };
    },
  };

  const channel = createPairedChannel();
  const detach = attachRenderWorker(channel.workerScope, {
    engine: imageEngine,
    renderer,
    maxRendersPerSession: options.maxRendersPerSession,
  });
  const studio = createStudioEngine(undefined, channel.mainWorker);

  return {
    studio,
    channel,
    previewSizes,
    get previewRenders() {
      return previewRenders;
    },
    get pngRenders() {
      return pngRenders;
    },
    dispose() {
      studio.dispose();
      detach();
    },
  };
}

describe('Render worker sync, caching, sessions, and transfers', () => {
  it('discards queued and in-flight drafts even when cancellation needs no redraw', async () => {
    const harness = createTestHarness();
    const config = makeConfig();
    const files = new Map([['art.svg', RedSvg]]);
    const full = { size: 512, enclosure: 'squircle', circleMask: false } as const;
    const draft = { ...full, size: 256, draft: true };
    try {
      const { renderPreview, discardDraft } = harness.studio;
      await renderPreview(config, files, full);
      const first = renderPreview(config, files, draft);
      const queued = renderPreview(config, files, { ...draft, size: 320 });
      discardDraft();
      await expect(queued).rejects.toBeInstanceOf(SupersededError);
      await first;

      // Starting the same drag again must not revive a cancelled renderer or its pixels.
      const next = await renderPreview(config, files, draft);
      expect(next.cached).toBe(false);
      expect((await renderPreview(config, files, draft)).cached).toBe(true);
      expect(harness.previewSizes).toEqual([[512], [256], [256]]);
      // At 1× a draft can be the same size as the committed frame.
      for (const size of [512, 1344]) {
        const committed = { ...full, size };
        await renderPreview(config, files, committed);
        await renderPreview(config, new Map([['art.svg', BlueSvg]]), { ...committed, draft: true });
        discardDraft();
        expect((await renderPreview(config, files, committed)).cached).toBe(true);
      }
    } finally {
      harness.dispose();
    }
  });

  it('keeps drag samples separate and releases their renderer even on a cached commit', async () => {
    const harness = createTestHarness();
    const config = makeConfig();
    const red = new Map([['art.svg', RedSvg]]);
    const blue = new Map([['art.svg', BlueSvg]]);
    const full = { size: 512, enclosure: 'squircle', circleMask: false } as const;
    const draft = { ...full, size: 256, draft: true };
    try {
      const preview = harness.studio.renderPreview;
      await preview(config, red, full);
      await preview(config, red, draft);
      await preview(config, blue, draft);
      expect((await preview(config, red, full)).cached).toBe(true);
      await preview(config, red, draft);
      await preview(config, blue, full);
      expect(harness.previewSizes).toEqual([[512, 512], [256, 256], [256]]);

      // At 1× the release reuses the draft. The next drag must leave it available for cancellation.
      const sameSize = { ...full, draft: true };
      await preview(config, red, sameSize);
      expect((await preview(config, red, full)).cached).toBe(true);
      await preview(config, new Map([['art.svg', BlueSvg.replace('#0000ff', '#00ff00')]]), sameSize);
      harness.studio.discardDraft();
      expect((await preview(config, red, full)).cached).toBe(true);
    } finally {
      harness.dispose();
    }
  });

  it('invalidates caches on file patches and recipe edits without re-transferring unchanged files', async () => {
    const harness = createTestHarness();
    const sharedPng = new Uint8Array(8 * 1024).fill(5);
    const filesA = new Map<string, FileContent>([
      ['art.svg', RedSvg],
      ['photo.png', sharedPng],
    ]);
    const filesB = new Map<string, FileContent>([
      ['art.svg', BlueSvg],
      ['photo.png', sharedPng],
    ]);
    const config1 = makeConfig();
    const config2 = makeConfig({
      recipe: { ...config1.recipe, background: { colors: ['#abcdef', '#abcdef'] } },
    });

    try {
      const first = await harness.studio.renderPreview(config1, filesA, {
        size: 64,
        enclosure: 'squircle',
        circleMask: false,
      });
      const editedFile = await harness.studio.renderPreview(config1, filesB, {
        size: 64,
        enclosure: 'squircle',
        circleMask: false,
      });
      const editedRecipe = await harness.studio.renderPreview(config2, filesB, {
        size: 64,
        enclosure: 'squircle',
        circleMask: false,
      });

      expect(first.rgba[0]).not.toBe(editedFile.rgba[0]);
      expect(editedFile.rgba[0]).not.toBe(editedRecipe.rgba[0]);
      expect(harness.channel.sentRequests[0]?.input.files).toMatchObject({ mode: 'replace', id: 1 });
      expect(harness.channel.sentRequests[1]?.input.files).toEqual({
        mode: 'patch',
        id: 2,
        baseId: 1,
        set: [['art.svg', BlueSvg]],
        remove: [],
      });
      expect(harness.channel.sentRequests[2]?.input.files).toEqual({ mode: 'reuse', id: 2 });
    } finally {
      harness.dispose();
    }
  });

  it('drops prior canvas edits while keeping independent thumbnail and mask entries', async () => {
    const harness = createTestHarness();
    const config = makeConfig();
    const red = new Map<string, FileContent>([['art.svg', RedSvg]]);
    const blue = new Map<string, FileContent>([['art.svg', BlueSvg]]);
    const draw = (files: Map<string, FileContent>, size: number, circleMask = false) =>
      harness.studio.renderPreview(config, files, { size, enclosure: 'squircle', circleMask });
    try {
      await draw(red, 128);
      await draw(blue, 128);
      await draw(red, 448);
      await draw(blue, 448);
      expect((await draw(red, 128)).cached).toBe(true);
      expect((await draw(blue, 448, true)).cached).toBe(true);
      expect((await draw(blue, 448)).cached).toBe(true);
      expect((await draw(red, 448)).cached).toBe(false);
    } finally {
      harness.dispose();
    }
  });

  it('keeps cached preview buffers undetached across transfers, derives circle masks, and deduplicates in-flight renders', async () => {
    const harness = createTestHarness({ delayMs: 10 });
    const files = new Map<string, FileContent>([['art.svg', RedSvg]]);
    const config = makeConfig();

    try {
      // Two concurrent identical thumbnail requests share one render and both get undetached buffers.
      const [thumbA, thumbB] = await Promise.all([
        harness.studio.renderThumbnail(config, files, 64),
        harness.studio.renderThumbnail(config, files, 64),
      ]);
      expect(harness.previewRenders).toBe(1);
      expect(thumbA.rgba.byteLength).toBe(64 * 64 * 4);
      expect(thumbB.rgba.byteLength).toBe(64 * 64 * 4);
      expect(thumbA.rgba).toEqual(thumbB.rgba);
      expect(harness.channel.transferredResponses.every((entry) => entry.transferCount === 1)).toBe(true);

      // Cached hit after prior buffer transfers still returns complete pixels without re-rendering.
      const hit = await harness.studio.renderPreview(config, files, {
        size: 64,
        enclosure: 'squircle',
        circleMask: false,
      });
      expect(hit.cached).toBe(true);
      expect(harness.previewRenders).toBe(1);
      expect(hit.rgba).toEqual(thumbA.rgba);

      // Enabling circleMask derives from cached unmasked pixels without calling the renderer again.
      const masked = await harness.studio.renderPreview(config, files, {
        size: 64,
        enclosure: 'squircle',
        circleMask: true,
      });
      expect(masked.cached).toBe(true);
      expect(harness.previewRenders).toBe(1);
      // Corner pixel (0, 0) is clipped to alpha 0; center pixel (32, 32) stays opaque.
      expect(masked.rgba[3]).toBe(0);
      expect(masked.rgba[(32 * 64 + 32) * 4 + 3]).toBe(255);

      // Applying both settings must not multiply the partially covered edge a second time.
      for (const circleMask of [false, true]) {
        const circle = await harness.studio.renderPreview(config, files, { size: 64, enclosure: 'circle', circleMask });
        expect(circle.rgba.filter((_, i) => i % 4 === 3)).toEqual(masked.rgba.filter((_, i) => i % 4 === 3));
      }
      // A clear background resolves the requested shape to transparent.
      // The explicit launcher mask must still be applied.
      const clear = makeConfig({ recipe: { ...config.recipe, background: { colors: ['#00000000', '#00000000'] } } });
      const round = await harness.studio.renderPreview(clear, files, {
        size: 64,
        enclosure: 'circle',
        circleMask: true,
      });
      expect(round.rgba[3]).toBe(0);
      expect(round.rgba[(32 * 64 + 32) * 4 + 3]).toBe(255);
      expect(harness.pngRenders).toBe(0);
    } finally {
      harness.dispose();
    }
  });

  it('evicts synced files and recipes in lockstep and re-syncs cleanly when needed again', async () => {
    const harness = createTestHarness();
    const config = makeConfig();

    try {
      const firstFiles = new Map<string, FileContent>([['art.svg', RedSvg]]);
      const initial = await harness.studio.renderPreview(config, firstFiles, {
        size: 32,
        enclosure: 'squircle',
        circleMask: false,
      });

      // Push 35 distinct file sets and recipes (past MaxSyncedFileSets = 16 and MaxSyncedRecipes = 32).
      for (let i = 0; i < 35; i++) {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="${i + 1}" height="64" fill="#123456"/></svg>`;
        const nextFiles = new Map<string, FileContent>([[`art-${i}.svg`, svg]]);
        const nextConfig = makeConfig({
          recipe: {
            ...config.recipe,
            layers: [{ name: 'Art', src: `art-${i}.svg`, layout: { x: 0, y: 0, scale: 80 } }],
          },
        });
        await harness.studio.renderPreview(nextConfig, nextFiles, {
          size: 32,
          enclosure: 'squircle',
          circleMask: false,
        });
      }

      const fileDrops = harness.channel.sentRequests.filter((request) => (request.input.dropFiles?.length ?? 0) > 0);
      const recipeDrops = harness.channel.sentRequests.filter(
        (request) => (request.input.dropRecipes?.length ?? 0) > 0,
      );
      expect(fileDrops.length).toBeGreaterThan(0);
      expect(recipeDrops.length).toBeGreaterThan(0);

      // Re-requesting the evicted firstFiles re-syncs cleanly instead of referencing a dropped worker ID.
      const again = await harness.studio.renderPreview(config, firstFiles, {
        size: 32,
        enclosure: 'squircle',
        circleMask: false,
      });
      expect(again.rgba).toEqual(initial.rgba);
    } finally {
      harness.dispose();
    }
  });

  it('patches a large file set even when the byte budget evicts its base in the same message', async () => {
    const harness = createTestHarness();
    // 20 MiB asset exceeds half of the 32 MiB sync cap, so editing one SVG evicts baseId=1 in the same message.
    const largeAsset = new Uint8Array(20 * 1024 * 1024);
    const files1 = new Map<string, FileContent>([
      ['art.svg', RedSvg],
      ['backdrop.bin', largeAsset],
    ]);
    const files2 = new Map<string, FileContent>([
      ['art.svg', BlueSvg],
      ['backdrop.bin', largeAsset],
    ]);
    const config = makeConfig();

    try {
      const first = await harness.studio.renderPreview(config, files1, {
        size: 32,
        enclosure: 'squircle',
        circleMask: false,
      });
      const second = await harness.studio.renderPreview(config, files2, {
        size: 32,
        enclosure: 'squircle',
        circleMask: false,
      });

      expect(harness.channel.sentRequests[1]?.input).toMatchObject({
        files: { mode: 'patch', id: 2, baseId: 1, set: [['art.svg', BlueSvg]], remove: [] },
        dropFiles: [1],
      });
      expect(second.rgba[0]).not.toBe(first.rgba[0]);
    } finally {
      harness.dispose();
    }
  });

  it('surfaces EngineError with issues on missing assets or invalid recipes without poisoning caches', async () => {
    const harness = createTestHarness();
    const validFiles = new Map<string, FileContent>([['art.svg', RedSvg]]);
    const missingFiles = new Map<string, FileContent>();
    const config = makeConfig();
    const invalidConfig = makeConfig({
      recipe: { ...config.recipe, background: { colors: ['not-a-color', 'not-a-color'] } },
    });

    try {
      await expect(
        harness.studio.renderPreview(config, missingFiles, { size: 64, enclosure: 'squircle', circleMask: false }),
      ).rejects.toBeInstanceOf(EngineError);

      await expect(
        harness.studio.renderPreview(invalidConfig, validFiles, {
          size: 64,
          enclosure: 'squircle',
          circleMask: false,
        }),
      ).rejects.toMatchObject({
        name: 'EngineError',
        issues: expect.arrayContaining([expect.objectContaining({ message: expect.any(String) })]),
      });

      // Restoring the file and valid config succeeds on the next request.
      const ok = await harness.studio.renderPreview(config, validFiles, {
        size: 64,
        enclosure: 'squircle',
        circleMask: false,
      });
      expect(ok.rgba.byteLength).toBe(64 * 64 * 4);
    } finally {
      harness.dispose();
    }
  });

  it('rotates packaging sessions past maxRendersPerSession and transfers export ZIP buffers', async () => {
    const harness = createTestHarness({ maxRendersPerSession: 2 });
    const files = new Map<string, FileContent>([['art.svg', RedSvg]]);
    const config = makeConfig();

    try {
      // First build renders PNG into session #1.
      await harness.studio.renderPlatformGrid(config, files, 'web');
      const rendersAfterFirst = harness.pngRenders;
      expect(rendersAfterFirst).toBeGreaterThan(0);

      // Second build on same session reuses session #1's cached variant PNG.
      const zip1 = await harness.studio.buildExportZip(config, files, ['web']);
      expect(zip1.zip.byteLength).toBeGreaterThan(0);
      expect(harness.pngRenders).toBe(rendersAfterFirst);
      expect(harness.channel.transferredResponses.at(-1)).toEqual({ kind: 'export', transferCount: 1 });

      // Third packaging/export call crosses maxRendersPerSession = 2 and rotates to a fresh session.
      const zip2 = await harness.studio.buildExportZip(config, files, ['web']);
      expect(zip2.zip.byteLength).toBe(zip1.zip.byteLength);
      expect(harness.pngRenders).toBeGreaterThan(rendersAfterFirst);
    } finally {
      harness.dispose();
    }
  });
});

it('renders changed SVG assets through the default worker without DOM rasterization', async () => {
  const channel = createPairedChannel();
  const detach = attachRenderWorker(channel.workerScope);
  const studio = createStudioEngine(undefined, channel.mainWorker);
  const config = makeConfig({
    recipe: {
      name: 'Artwork',
      background: { colors: ['#00000000', '#00000000'] },
      layers: [{ name: 'Art', src: 'art.svg', liquidGlass: { enabled: false }, layout: { scale: 80, x: 0, y: 0 } }],
    },
  });
  const request = { size: 64, enclosure: 'transparent', circleMask: false } as const;
  try {
    await expect(studio.paintArtwork(RedSvg, 0)).rejects.toThrow(RangeError);
    const center = 4 * (32 * 64 + 32);
    for (const [svg, expected] of [
      [RedSvg, [255, 0, 0, 255]],
      [BlueSvg, [0, 0, 255, 255]],
    ] as const) {
      const probe = await studio.paintArtwork(svg, 64);
      expect([...probe.rgba.subarray(center, center + 4)]).toEqual(expected);
      const result = await studio.renderPreview(config, new Map([['art.svg', svg]]), request);
      expect([...result.rgba.subarray(center, center + 4)]).toEqual(expected);
      expect(result.rgba[3]).toBe(0);
    }
  } finally {
    studio.dispose();
    detach();
  }
});
