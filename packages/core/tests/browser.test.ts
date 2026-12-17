import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { MessageChannel } from 'node:worker_threads';

import { BuildManifestFileName, SharpImageEngine } from '@icon-studio/core';
import type { IconConfigV1 } from '@icon-studio/core';
import {
  buildIconsInMemory,
  connectRasterizer,
  createPixelImageEngine,
  decodePng,
  encodePng,
  inspectPng,
  resolveRecipeFromMemory,
  serveRasterizer,
  writeDocument,
} from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { unzipSync, zlibSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';

import { ensureSvgNamespace } from '#recipe/svg';
import { GlyphSvg, RingSvg, runFailure } from './helpers.ts';

const Slow = 120_000;
const PackageDir = path.resolve(import.meta.dirname, '..');

/** A 3 × 2 image: opaque red, green, blue, then half-transparent white, fully transparent black and opaque gray. */
const SamplePixels = Uint8Array.from([
  255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128, 0, 0, 0, 0, 90, 90, 90, 255,
]);

// Independent two-pixel PNGs cover layouts the RGBA/RGB encoder cannot produce.
describe('decodePng', () => {
  it.each([
    {
      format: 'two IDAT chunks and unassociated RGBA',
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAABElEQVR4nGPgXnv0/AAAAA1JREFU5GBnYGRiXgUAAW0AyQbgAdMAAAAASUVORK5CYII=',
      expected: [9, 8, 7, 0, 1, 2, 3, 170],
    },
    {
      format: 'RGB with a transparent color key',
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAABnRSTlMACgAUAB7FNin/AAAAD0lEQVR4nGPgEpHjEpEHAAGEAHqcn8DWAAAAAElFTkSuQmCC',
      expected: [10, 20, 30, 0, 10, 20, 31, 255],
    },
    {
      format: 'two 2-bit palette indices with partial transparency',
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABAgMAAACJTJcZAAAABlBMVEUKFB4oMjzVG7TpAAAAAXRSTlMn5extDQAAAApJREFUeJxjcAAAAEIAQSk39O8AAAAASUVORK5CYII=',
      expected: [40, 50, 60, 255, 10, 20, 30, 39],
    },
    {
      format: '4-bit grayscale with a transparent color key',
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABBAAAAAAUuc1XAAAAAnRSTlMABHH+CSEAAAAKSURBVHicY/ACAABMAEsGonsCAAAAAElFTkSuQmCC',
      expected: [68, 68, 68, 0, 170, 170, 170, 255],
    },
    {
      format: '16-bit grayscale and alpha',
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABEAQAAAAOu2tCAAAAEUlEQVR4nGPw/M/AeMe3hhEADp8C8IhWxR0AAAAASUVORK5CYII=',
      expected: [73, 73, 73, 0, 220, 220, 220, 124],
    },
    {
      format: '16-bit RGB keys differing only in the low byte',
      png: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABEAIAAAAr0DSeAAAABnRSTlMKABQAHgDEB9vgAAAAEUlEQVR4nGPgYhBhkGMAk4wAAwYAevQXHSgAAAAASUVORK5CYII=',
      expected: [10, 20, 30, 0, 10, 20, 30, 255],
    },
  ])('decodes $format', ({ png, expected }) => {
    const bytes = Buffer.from(png, 'base64');
    const decoded = decodePng(bytes);
    expect(decoded.data).toEqual(Uint8ClampedArray.from(expected));
  });
});

describe('encodePng', () => {
  it('round-trips straight RGBA exactly when alpha is preserved', async () => {
    const png = encodePng(SamplePixels, 3, 2, { alpha: 'preserve' });

    expect(await Effect.runPromise(inspectPng(png))).toMatchObject({
      width: 3,
      height: 2,
      channels: 4,
      hasAlpha: true,
      isOpaque: false,
    });
    expect([...decodePng(png).data]).toEqual([...SamplePixels]);
  });

  it('writes true RGB over the background when opaque', async () => {
    const png = encodePng(SamplePixels, 3, 2, { alpha: 'opaque', background: { r: 0, g: 0, b: 0 } });

    expect(await Effect.runPromise(inspectPng(png))).toMatchObject({
      channels: 3,
      hasAlpha: false,
      isOpaque: true,
      cornerAlpha: [255, 255, 255, 255],
    });
    // Half-transparent white over black is 128 gray; the transparent pixel becomes the background.
    expect([...decodePng(png).data]).toEqual([
      255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 128, 128, 128, 255, 0, 0, 0, 255, 90, 90, 90, 255,
    ]);
  });

  it('rejects truncated scanlines and invalid PNG row filter bytes', () => {
    const valid = encodePng(SamplePixels, 3, 2, { alpha: 'opaque' });
    // Replace IDAT payload with truncated zlib data (only 3 bytes instead of 2 * (3 * 3 + 1) = 20).
    const shortIdat = zlibSync(new Uint8Array([0, 255, 0]));
    const truncated = replaceIdatPayload(valid, shortIdat);
    expect(() => decodePng(truncated)).toThrow(/Truncated PNG image data/);

    // Replace IDAT payload with a valid-length buffer whose first row uses an invalid filter byte (9).
    const badRows = new Uint8Array(2 * (3 * 3 + 1));
    badRows[0] = 9;
    const badFilter = replaceIdatPayload(valid, zlibSync(badRows));
    expect(() => decodePng(badFilter)).toThrow(/Unsupported PNG filter type/);

    // Removing the last 5 bytes leaves a truncated IEND chunk header, which must fail.
    expect(() => decodePng(valid.subarray(0, valid.length - 5))).toThrow(/Truncated PNG chunk/);
  });
});

describe('rasterizer bridge, SVG namespace and data URL errors', () => {
  it('transfers owned buffers directly and copies buffers from rasterizers without explicit ownership', async () => {
    const owned = new Uint8ClampedArray(16);
    owned.set([10, 20, 30, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const channel1 = new MessageChannel();
    const stopOwned = serveRasterizer(channel1.port1, {
      ownsBuffer: true,
      rasterizeSvg: async () => ({ width: 2, height: 2, data: owned }),
      measureImage: async () => ({ width: 2, height: 2 }),
    });
    try {
      const client = connectRasterizer(channel1.port2);
      const received = await client.rasterizeSvg('<svg/>', 2, 2);
      // Owned buffer is detached after direct zero-copy transfer.
      expect(owned.byteLength).toBe(0);
      expect([...received.data.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
    } finally {
      stopOwned();
      channel1.port1.close();
      channel1.port2.close();
    }

    // A rasterizer that caches/reuses its buffer without `ownsBuffer: true` must succeed on repeated calls.
    const cached = new Uint8ClampedArray(16);
    cached.set([40, 50, 60, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const channel2 = new MessageChannel();
    const stopCached = serveRasterizer(channel2.port1, {
      rasterizeSvg: async () => ({ width: 2, height: 2, data: cached }),
      measureImage: async () => ({ width: 2, height: 2 }),
    });
    try {
      const client = connectRasterizer(channel2.port2);
      const first = await client.rasterizeSvg('<svg/>', 2, 2);
      const second = await client.rasterizeSvg('<svg/>', 2, 2);
      expect(cached.byteLength).toBe(16);
      expect([...first.data.subarray(0, 4)]).toEqual([40, 50, 60, 255]);
      expect([...second.data.subarray(0, 4)]).toEqual([40, 50, 60, 255]);
    } finally {
      stopCached();
      channel2.port1.close();
      channel2.port2.close();
    }
  });

  it('adds xmlns to the parsed root <svg>, ignoring leading comments and data-xmlns attributes', () => {
    const input = '<!-- <svg> --><svg data-xmlns="fake" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    expect(ensureSvgNamespace(input)).toBe(
      '<!-- <svg> --><svg xmlns="http://www.w3.org/2000/svg" data-xmlns="fake" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
    );
  });

  it('reports malformed SVG and raster data URLs (including missing delimiters) as typed AssetErrors', async () => {
    const cases = [
      'data:image/svg+xml;base64,!!!',
      'data:image/svg+xml',
      'data:image/png;base64,!!!',
      'data:image/png',
    ];
    for (const src of cases) {
      expect(await runFailure(resolveRecipeFromMemory({ layers: [{ name: 'Bad', src }] }, new Map()))).toMatchObject({
        _tag: 'AssetError',
        issues: [expect.objectContaining({ code: 'invalid_data_url' })],
      });
    }
  });
});

describe('buildIconsInMemory', () => {
  it(
    'applies only target paths inside the ZIP and keeps the recipe output settings',
    async () => {
      const output = { manifest: true, dir: 'dist/site', targets: { web: 'public', pwa: 'public/icons' } };
      const resolved = await Effect.runPromise(
        resolveRecipeFromMemory(
          JSON.stringify({
            $version: 1,
            output,
            targets: { web: {}, pwa: { manifest: true } },
            background: { fill: '#202020' },
            layers: [{ type: 'image', src: GlyphSvg }],
          }),
          new Map(),
        ),
      );
      expect(writeDocument(resolved.config).output).toEqual(output);
      expect(writeDocument(resolved.config).targets?.pwa?.manifest).toBe(true);
      const { zip } = await Effect.runPromise(
        buildIconsInMemory({ resolved, targets: ['web', 'pwa'], imageEngine: SharpImageEngine }),
      );
      expect(Object.keys(unzipSync(zip))).toEqual(
        expect.arrayContaining(['public/favicon.svg', 'public/icons/manifest.webmanifest', 'build-manifest.json']),
      );
    },
    Slow,
  );

  it(
    'builds every default target from in-memory files through a message-port rasterizer',
    async () => {
      const config: IconConfigV1 = {
        schemaVersion: 1,
        recipe: {
          name: 'Memory',
          background: { hue: 200 },
          layers: [
            { name: 'Symbol', src: 'art/symbol.svg', liquidGlass: { specular: true } },
            { name: 'Accent', src: 'art/accent.svg', opacity: 80 },
          ],
        },
      };
      // The main thread side rasterizes SVG; the other end does all pixel math in TypeScript, as a worker would.
      const channel = new MessageChannel();
      const stopServing = serveRasterizer(channel.port1, SharpImageEngine);
      try {
        const resolved = await Effect.runPromise(
          resolveRecipeFromMemory(
            JSON.stringify(config),
            new Map<string, string | Uint8Array>([
              ['project/art/symbol.svg', GlyphSvg],
              ['project/art/accent.svg', new TextEncoder().encode(RingSvg)],
            ]),
            { recipePath: 'project/icon.json' },
          ),
        );
        const imageEngine = createPixelImageEngine(connectRasterizer(channel.port2));
        const { manifest, files, zip } = await Effect.runPromise(buildIconsInMemory({ resolved, imageEngine }));

        expect(new Set(manifest.artifacts.map((artifact) => artifact.target))).toEqual(
          new Set(['web', 'pwa', 'android', 'ios', 'windows', 'macos']),
        );
        expect([...files.keys()].toSorted()).toEqual(manifest.artifacts.map((artifact) => artifact.path).toSorted());

        expect(files.has(BuildManifestFileName)).toBe(false);
        const archived = unzipSync(zip);
        expect(Object.keys(archived).toSorted()).toEqual([...files.keys()].toSorted());
        for (const [file, bytes] of files) {
          expect(archived[file], file).toEqual(bytes);
        }

        for (const artifact of manifest.artifacts) {
          const bytes = files.get(artifact.path) ?? new Uint8Array();
          expect(bytes.length, artifact.path).toBe(artifact.bytes);
          expect(createHash('sha256').update(bytes).digest('hex'), artifact.path).toBe(artifact.sha256);
          if (artifact.format === 'png' && artifact.alpha === 'opaque') {
            expect(await Effect.runPromise(inspectPng(bytes)), artifact.path).toMatchObject({
              hasAlpha: false,
              isOpaque: true,
              width: artifact.width,
            });
          }
        }

        const iosPngs = manifest.artifacts.filter((artifact) => artifact.target === 'ios' && artifact.format === 'png');
        expect(iosPngs.length).toBeGreaterThan(0);
        expect(iosPngs.every((artifact) => artifact.alpha === 'opaque')).toBe(true);

        const round = files.get('android/res/mipmap-xxxhdpi/ic_launcher_round.png') ?? new Uint8Array();
        const roundInspection = await Effect.runPromise(inspectPng(round));
        expect(roundInspection.cornerAlpha).toEqual([0, 0, 0, 0]);
        expect(
          decodePng(round).data[
            (roundInspection.width * (roundInspection.height / 2) + roundInspection.width / 2) * 4 + 3
          ],
        ).toBe(255);
      } finally {
        stopServing();
        channel.port1.close();
        channel.port2.close();
      }
    },
    Slow,
  );
});

describe('browser entry', () => {
  it('imports nothing from Node or sharp, directly or through its modules', async () => {
    const packageJson: unknown = JSON.parse(await readFile(path.join(PackageDir, 'package.json'), 'utf8'));
    const importsMap = readImportsMap(packageJson);
    const visited = new Set<string>();
    const external = new Set<string>();
    const pending = [path.join(PackageDir, 'src/browser.ts')];

    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (visited.has(file)) {
        continue;
      }
      visited.add(file);
      const source = await readFile(file, 'utf8');
      for (const match of source.matchAll(ImportPattern)) {
        const specifier = match[1] ?? match[2] ?? '';
        const local = resolveLocal(specifier, file, importsMap);
        if (local === undefined) {
          external.add(specifier);
        } else {
          pending.push(local);
        }
      }
    }

    expect(visited.size).toBeGreaterThan(20);
    expect([...external].filter((specifier) => specifier.startsWith('node:') || specifier === 'sharp')).toEqual([]);
    expect([...external].toSorted()).toEqual(['effect', 'fflate']);
  });
});

/** Static `import` and `export … from` specifiers, type-only ones included. */
const ImportPattern = /^(?:import|export)\b[^'"]*?\bfrom\s+'([^']+)'|^import\s+'([^']+)'/gm;

function readImportsMap(packageJson: unknown): ReadonlyMap<string, string> {
  const imports =
    typeof packageJson === 'object' && packageJson !== null && 'imports' in packageJson ? packageJson.imports : {};
  return new Map(
    Object.entries(typeof imports === 'object' && imports !== null ? imports : {}).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

/** Resolves a relative or `#` specifier to a source file, or `undefined` for a package. */
function resolveLocal(specifier: string, from: string, importsMap: ReadonlyMap<string, string>) {
  if (specifier.startsWith('.')) {
    return path.resolve(path.dirname(from), specifier);
  }
  if (!specifier.startsWith('#')) {
    return undefined;
  }
  for (const [pattern, target] of importsMap) {
    if (pattern === specifier) {
      return path.join(PackageDir, target);
    }
    const [prefix = '', suffix = ''] = pattern.split('*');
    if (pattern.includes('*') && specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      return path.join(
        PackageDir,
        target.replace('*', specifier.slice(prefix.length, specifier.length - suffix.length)),
      );
    }
  }
  throw new Error(`No package import matches ${specifier}`);
}

/** Replaces the single IDAT chunk payload in a test PNG while preserving valid chunk framing. */
function replaceIdatPayload(png: Uint8Array, payload: Uint8Array): Uint8Array {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let offset = 8; offset + 8 <= png.length;) {
    const length = view.getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    if (type === 'IDAT') {
      const head = png.subarray(0, offset);
      const tail = png.subarray(offset + 12 + length);
      const chunk = new Uint8Array(12 + payload.length);
      new DataView(chunk.buffer).setUint32(0, payload.length);
      chunk.set(new TextEncoder().encode('IDAT'), 4);
      chunk.set(payload, 8);
      const out = new Uint8Array(head.length + chunk.length + tail.length);
      out.set(head, 0);
      out.set(chunk, head.length);
      out.set(tail, head.length + chunk.length);
      return out;
    }
    offset += 12 + length;
  }
  throw new Error('IDAT chunk not found');
}
