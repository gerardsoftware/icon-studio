import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { SharpImageEngine, buildDefinition, previewIcon, runDoctor } from '@icon-studio/core';
import {
  buildIconsInMemory,
  createPreviewRenderer,
  createRendererSession,
  decodePng,
  deriveRenderVariant,
  openRendererSession,
  resolveRecipeFromMemory,
} from '@icon-studio/core/browser';
import type { IconRenderer } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { describe, expect, it } from 'vite-plus/test';

import { GlyphSvg, TinyPng, runFailure, writeProject } from './helpers.ts';

const Recipe = { layers: [{ name: 'Glyph', src: 'glyph.svg' }] };
const Files = { 'icon.json': JSON.stringify(Recipe), 'glyph.svg': GlyphSvg };
const Resolve = resolveRecipeFromMemory(Recipe, new Map(Object.entries(Files)));

// A recognizable center pixel and clear corners let the same fixture exercise all three preview paths.
const DiscRenderer: IconRenderer = {
  info: { renderer: 'test-disc', mode: 'cpu', version: '1.0' },
  renderPng: (recipe, { size }, engine) => {
    if (!recipe.layers?.length) {
      throw new Error('Expected resolved layers');
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="50%" cy="50%" r="40%" fill="#e20643"/></svg>`;
    return engine.rasterizeSvg(svg, size, size).then((pixels) => engine.encodeRender(pixels, size));
  },
};

function centerPixel(png: Uint8Array) {
  const { width, data } = decodePng(png);
  const offset = (width * (width + 1) * 4) / 2;
  return [...data.subarray(offset, offset + 4)];
}

describe('custom renderers', () => {
  it('uses the supplied renderer for disk previews, packaged icons, and in-memory exports', async () => {
    const dir = await writeProject(Files);
    const recipePath = path.join(dir, 'icon.json');
    const outPath = path.join(dir, 'preview.png');
    const outDir = path.join(dir, 'icons');
    const renderer = DiscRenderer;
    const targets = ['web'] as const;
    await Effect.runPromise(previewIcon({ recipePath, outPath, size: 64, renderer }));
    const disk = await Effect.runPromise(
      buildDefinition({ recipe: recipePath }, { dir: outDir, renderer, only: targets }),
    );
    const resolved = await Effect.runPromise(Resolve);
    const memory = await Effect.runPromise(buildIconsInMemory({ resolved, renderer, targets }));

    expect(disk.manifest.renderer).toEqual(renderer.info);
    expect(memory.manifest.renderer).toEqual(renderer.info);
    const favicon = 'web/favicon-32.png';
    const bytes = await readFile(path.join(outDir, favicon));
    expect(centerPixel(await readFile(outPath))).toEqual([226, 6, 67, 255]);
    expect(centerPixel(bytes)).toEqual([226, 6, 67, 255]);
    // The two PNG codecs may compress differently. Compare decoded edges and alpha.
    expect(decodePng(memory.files.get(favicon) ?? new Uint8Array()).data).toEqual(decodePng(bytes).data);
    expect(new TextDecoder().decode(memory.files.get('web/favicon.svg'))).toContain('linearGradient');
  });

  it('previews the selected PNG when no fast path exists and uses a supplied fast path directly', async () => {
    const variant = deriveRenderVariant(await Effect.runPromise(Resolve), { size: 32 });
    const preview = createPreviewRenderer(SharpImageEngine, DiscRenderer);
    const pixels = await preview(variant.recipe, variant);
    const offset = (16 * 32 + 16) * 4;
    expect(pixels.slice(offset, offset + 4)).toEqual(Uint8ClampedArray.of(226, 6, 67, 255));

    const frame = new Uint8ClampedArray(32 * 32 * 4);
    const fast = createPreviewRenderer(SharpImageEngine, {
      ...DiscRenderer,
      createPreview: () => () => Promise.resolve(frame),
    });
    expect(await fast(variant.recipe, variant)).toBe(frame);
  });

  it('shares concurrent work within a session and keeps different renderer caches separate', async () => {
    const variant = deriveRenderVariant(await Effect.runPromise(Resolve), { size: 32 });
    let calls = 0;
    const session = await Effect.runPromise(
      openRendererSession(SharpImageEngine, {
        ...DiscRenderer,
        renderPng: (...args) => {
          calls++;
          return DiscRenderer.renderPng(...args);
        },
      }),
    );
    const [one, two] = await Promise.all([
      Effect.runPromise(session.renderVariant(variant)),
      Effect.runPromise(session.renderVariant(variant)),
    ]);
    expect(calls).toBe(1);
    expect(one.png).toBe(two.png);
    expect(two.cached).toBe(true);
    const other = await Effect.runPromise(createRendererSession(SharpImageEngine).renderVariant(variant));
    expect(other.cached).toBe(false);
    expect(centerPixel(other.png)).not.toEqual(centerPixel(one.png));
  });

  it('does not retain oversized backing buffers or repopulate a cleared session from pending work', async () => {
    const variant = deriveRenderVariant(await Effect.runPromise(Resolve), { size: 32 });
    const png = (await DiscRenderer.renderPng(variant.recipe, variant, SharpImageEngine)).slice();
    const large = new Uint8Array(new ArrayBuffer(png.byteLength + 1), 0, png.length);
    large.set(png);
    let calls = 0;
    const session = createRendererSession(
      SharpImageEngine,
      {
        ...DiscRenderer,
        renderPng: async () => (++calls === 1 ? large : png),
      },
      { maxCacheBytes: png.buffer.byteLength },
    );
    const render = () => Effect.runPromise(session.renderVariant(variant));
    await render();
    const pending = render();
    session.clearCache?.();
    expect((await pending).cached).toBe(false);
    expect((await render()).cached).toBe(false);
    expect((await render()).cached).toBe(true);
  });

  it('reports renderer failures, discards invalid sizes and allows a later retry', async () => {
    const variant = deriveRenderVariant(await Effect.runPromise(Resolve), { size: 32 });
    let attempt = 0;
    const session = createRendererSession(SharpImageEngine, {
      ...DiscRenderer,
      renderPng: (...args) => {
        attempt++;
        if (attempt === 1) {
          throw new Error('unsupported material');
        }
        return attempt === 2 ? Promise.resolve(TinyPng) : DiscRenderer.renderPng(...args);
      },
    });
    const render = session.renderVariant(variant);
    expect(await runFailure(render)).toMatchObject({
      code: 'renderer_error',
      message: expect.stringContaining('unsupported material'),
    });
    expect((await runFailure(render)).message).toContain('1 × 1');
    expect((await Effect.runPromise(render)).cached).toBe(false);
    expect((await Effect.runPromise(render)).cached).toBe(true);
  });

  it('checks the selected renderer in doctor', async () => {
    const report = await Effect.runPromise(runDoctor(DiscRenderer));
    expect(report.checks).toContainEqual(
      expect.objectContaining({ id: 'renderer', label: 'test-disc', status: 'pass' }),
    );
  });
});
