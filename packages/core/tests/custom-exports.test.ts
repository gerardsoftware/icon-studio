import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  buildDefinition,
  buildIconsInMemory,
  decodePng,
  resolveRecipeFromMemory,
  SharpImageEngine,
  validateIcon,
} from '@icon-studio/core';
import type { IconDocument } from '@icon-studio/core';
import { Effect } from 'effect';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';

import { RingSvg, runFailure, TinyPng, writeProject } from './helpers.ts';

const Base = {
  $version: 1,
  background: { fill: '#102030' },
  layers: [{ type: 'ellipse', width: 512, height: 512, id: 'logo', fill: '#FFFFFF', effects: { glass: true } }],
  variants: {
    ink: {
      name: 'Ink',
      background: { fill: 'transparent' },
      layers: { logo: { fill: '#FF6600', effects: { glass: false } } },
    },
    night: {
      name: 'Night',
      background: { fill: '#ABCDEF' },
      layers: { logo: { fill: '#00FF00', effects: { glass: false } } },
    },
    themed: { name: 'Themed', type: 'monochrome' },
  },
  targets: {},
} satisfies IconDocument;

async function memoryBuild(document: IconDocument) {
  const resolved = await Effect.runPromise(resolveRecipeFromMemory(document, new Map()));
  return Effect.runPromise(buildIconsInMemory({ resolved, imageEngine: SharpImageEngine }));
}

async function rasterize(svg: string) {
  const png = await SharpImageEngine.renderSvgToPng(svg, 64, { alpha: 'preserve' });
  return decodePng(png).data;
}

function pixel(data: Uint8ClampedArray, x: number, y: number) {
  const start = (y * 64 + x) * 4;
  return [...data.subarray(start, start + 4)];
}

describe('Standalone icon exports', { timeout: 30_000 }, () => {
  it('writes only named files when the recipe disables platform sets, sharing a PNG master across sizes', async () => {
    const { manifest, zip } = await memoryBuild({
      ...Base,
      output: {
        exports: [
          { file: 'art/logo.svg', size: 64, variant: 'ink' },
          { file: 'art/logo.png', size: 64, variant: 'ink' },
          { file: 'brand.png', size: 128, variant: 'ink' },
        ],
      },
    });
    expect(manifest.targets).toEqual([]);
    expect(manifest.variants).toHaveLength(1);
    expect(manifest.variants[0]).toMatchObject({ size: 1024, enclosure: 'transparent' });
    expect(manifest.artifacts.map(({ target }) => target)).toEqual(['custom', 'custom', 'custom']);
    const archive = unzipSync(zip);
    expect(Object.keys(archive)).toEqual(['art/logo.png', 'art/logo.svg', 'brand.png']);
    const svg = new TextDecoder().decode(archive['art/logo.svg']);
    expect(svg).toContain('width="64" height="64" viewBox="0 0 1024 1024"');
    expect(svg).not.toMatch(/<feGaussianBlur|<image/);
    const { data, width } = decodePng(archive['art/logo.png']!);
    expect(width).toBe(64);
    for (const pixels of [data, await rasterize(svg)]) {
      expect(pixels[3]).toBe(0);
      expect(pixel(pixels, 32, 32)).toEqual([255, 102, 0, 255]);
    }
    expect(decodePng(archive['brand.png']!).width).toBe(128);
  });

  it('keeps the selected design independent of the web favicon and of platform output folders', async () => {
    const { files, manifest } = await memoryBuild({
      ...Base,
      favicon: { src: RingSvg },
      targets: { web: {}, pwa: { manifest: { name: 'Example', icons: [] } } },
      output: {
        targets: { web: 'public', pwa: 'public/mobile' },
        exports: [
          { file: 'dark.svg', variant: 'night' },
          { file: 'dark.png', variant: 'night', size: 64 },
        ],
      },
    });
    expect(manifest.targets).toEqual(['web', 'pwa']);
    const text = (file: string) => new TextDecoder().decode(files.get(file));
    expect(text('public/favicon.svg')).toBe(RingSvg);
    const svg = await rasterize(text('dark.svg'));
    expect(pixel(svg, 32, 32)).toEqual([0, 255, 0, 255]);
    expect(pixel(svg, 32, 8)).toEqual([171, 205, 239, 255]);
    const { data } = decodePng(files.get('dark.png')!);
    expect(data[3]).toBe(0);
    expect(data[4 * 32 + 3]).toBeGreaterThan(240);
    expect(pixel(data, 32, 32)).toEqual([0, 255, 0, 255]);
    expect(text('public/head.html')).toContain('href="/mobile/manifest.webmanifest"');
    expect(text('public/mobile/manifest.webmanifest')).toContain('"name": "Example"');
    expect(manifest.integration.join(' ')).toContain('public/mobile/manifest.webmanifest');
    expect(manifest.integration.join(' ')).not.toContain('manifest-icons.json');
  });

  it.each([false, undefined])('omits the PWA manifest and link when manifest is %s', async (manifest) => {
    const { files } = await memoryBuild({ ...Base, targets: { pwa: manifest === undefined ? {} : { manifest } } });
    expect([...files.keys()].toSorted()).toEqual([
      'web/apple-touch-icon.png',
      'web/head.html',
      'web/icon-192.png',
      'web/icon-512.png',
      'web/maskable-192.png',
      'web/maskable-512.png',
    ]);
    expect(new TextDecoder().decode(files.get('web/head.html'))).not.toContain('manifest');
  });

  it('reads a PWA template relative to the recipe and keeps its metadata while updating icons', async () => {
    const template = { name: 'Orbit', display: 'fullscreen', start_url: '/app/', theme_color: '#AABBCC', icons: [] };
    const doc = { ...Base, targets: { pwa: { manifest: 'app.webmanifest' } } };
    const dir = await writeProject({
      'icon.json': JSON.stringify(doc),
      'app.webmanifest': JSON.stringify(template),
    });
    const result = await Effect.runPromise(buildDefinition({ recipe: path.join(dir, 'icon.json') }));
    const manifest = JSON.parse(await readFile(path.join(result.outDir, 'web/manifest.webmanifest'), 'utf8'));
    expect(manifest).toMatchObject({
      ...template,
      icons: expect.arrayContaining([expect.objectContaining({ src: 'icon-192.png' })]),
    });
    expect(manifest.icons).toHaveLength(4);
    expect(await readFile(path.join(dir, 'app.webmanifest'), 'utf8')).toBe(JSON.stringify(template));
  });

  it('allows an API caller to request only custom files and records them on disk', async () => {
    const dir = await writeProject({});
    const result = await Effect.runPromise(
      buildDefinition(Base, {
        dir,
        only: [],
        manifest: true,
        exports: [{ file: 'icons/mark.svg' }],
      }),
    );
    expect(result.files).toMatchObject([{ path: 'icons/mark.svg', target: 'custom', format: 'svg' }]);
    expect(await readFile(path.join(dir, 'icons/mark.svg'), 'utf8')).toContain('width="1024" height="1024"');
    expect(JSON.parse(await readFile(path.join(dir, 'build-manifest.json'), 'utf8'))).toEqual(result.manifest);
  });

  it.each(['../icon.png', '/root.svg', 'dir/../../file.png', String.raw`build\file.svg`, 'photo.jpg'])(
    'rejects %s',
    async (file) => {
      const error = await runFailure(resolveRecipeFromMemory({ ...Base, output: { exports: [{ file }] } }, new Map()));
      expect(error.message).toContain('output.exports.0.file');
    },
  );

  it('refuses to drop raster layers from an explicitly requested SVG', async () => {
    const doc = {
      ...Base,
      layers: [{ type: 'image', id: 'logo', src: 'photo.png' }],
      output: { exports: [{ file: 'photo.svg' }] },
    } satisfies IconDocument;
    const dir = await writeProject({ 'icon.json': JSON.stringify(doc), 'photo.png': TinyPng });
    const validation = await runFailure(validateIcon({ recipePath: path.join(dir, 'icon.json') }));
    expect(validation).toMatchObject({
      _tag: 'RecipeError',
      issues: [{ path: 'output.exports.0.file', code: 'raster_in_svg' }],
    });
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(doc, new Map([['photo.png', TinyPng]])));
    const error = await runFailure(buildIconsInMemory({ resolved, targets: [], imageEngine: SharpImageEngine }));
    expect(error).toMatchObject({ _tag: 'PackageError', target: 'custom' });
    expect(error.message).toMatch(/photo\.svg.*vector.*PNG/);
  });

  it.each(['missing', 'themed'])('rejects invalid API variant %s before writing files', async (variant) => {
    const dir = await writeProject({});
    const error = await runFailure(buildDefinition(Base, { dir, exports: [{ file: 'mark.png', variant }] }));
    expect(error).toMatchObject({ _tag: 'RecipeError', issues: [{ path: 'output.exports.0.variant' }] });
  });

  it('rejects collisions with remapped platform assets before publishing a build', async () => {
    const dir = await writeProject({ 'favicon.svg': 'keep me' });
    const error = await runFailure(
      buildDefinition(
        { ...Base, targets: { web: {} } },
        {
          dir,
          targets: { web: '.' },
          exports: [{ file: 'Favicon.svg' }],
        },
      ),
    );
    expect(error.message).toMatch(/Favicon\.svg is emitted twice/);
    expect(await readFile(path.join(dir, 'favicon.svg'), 'utf8')).toBe('keep me');
  });
});
