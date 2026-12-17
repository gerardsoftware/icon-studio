import {
  SharpImageEngine,
  buildIconsInMemory,
  decodeIcns,
  decodeIco,
  decodePng,
  resolveRecipeFromMemory,
  validateResolvedRecipe,
} from '@icon-studio/core';
import type { IconDocument } from '@icon-studio/core';
import { Effect } from 'effect';
import { describe, expect, it } from 'vite-plus/test';

import { RingSvg } from './helpers.ts';

const recipe = {
  $version: 1,
  background: { fill: '#101010' },
  favicon: { src: RingSvg },
  layers: [{ type: 'rectangle', id: 'logo', width: 512, height: 512, fill: '#FF0000', effects: { glass: false } }],
  variants: {
    green: { name: 'Green', layers: { logo: { fill: '#00FF00' } } },
    blue: {
      name: 'Blue',
      background: { fill: 'transparent', fallback: '#FF9900' },
      layers: { logo: { fill: '#0000FF' } },
    },
    silhouette: { name: 'Silhouette', type: 'monochrome', layers: { logo: { x: 40, scale: 50 } } },
  },
  targets: {
    web: { variant: 'blue' },
    pwa: { standard: 'blue', maskable: 'green', appleTouch: 'default' },
    ios: { variant: 'green', dark: 'blue' },
    macos: { variant: 'green', dark: 'default' },
    android: { variant: 'blue', monochrome: 'silhouette' },
    windows: { variant: 'green' },
  },
} satisfies IconDocument;

const red = [255, 0, 0, 255];
const green = [0, 255, 0, 255];
const blue = [0, 0, 255, 255];

function sample(bytes: Uint8Array, x = 0.5, y = 0.5) {
  const { width, data } = decodePng(bytes);
  const offset = (Math.floor(width * y) * width + Math.floor(width * x)) * 4;
  return [...data.subarray(offset, offset + 4)];
}

describe('Named variants', () => {
  it('routes color, silhouette, and dark slots independently across packaged files', async () => {
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(recipe, new Map()));
    const report = validateResolvedRecipe(resolved);
    expect(report.favicon).toMatchObject({ source: 'composed', vector: true, glass: false });
    expect(report.monochrome).toEqual({ enabled: true, ready: true });
    expect(report.warnings).toContainEqual(expect.stringMatching(/android.*fallback/i));
    const { files } = await Effect.runPromise(buildIconsInMemory({ resolved, imageEngine: SharpImageEngine }));
    const read = (path: string) => {
      const bytes = files.get(path);
      if (!bytes) {
        throw new Error('Missing ' + path);
      }
      return bytes;
    };
    expect(sample(read('web/favicon-32.png'))).toEqual(blue);
    const svg = new TextDecoder().decode(read('web/favicon.svg'));
    expect(sample(await SharpImageEngine.renderSvgToPng(svg, 64, { alpha: 'preserve' }))).toEqual(blue);
    expect(sample(read('web/icon-512.png'))).toEqual(blue);
    expect(sample(read('web/icon-512.png'), 0, 0)[3]).toBe(0);
    expect(sample(read('web/maskable-512.png'))).toEqual(green);
    expect(sample(read('web/apple-touch-icon.png'))).toEqual(red);
    expect(sample(read('ios/AppIcon.appiconset/icon-1024.png'))).toEqual(green);
    expect(sample(read('ios/AppIcon.appiconset/icon-dark-1024.png'))).toEqual(blue);

    const android = 'android/res/mipmap-xxxhdpi/';
    expect(sample(read(android + 'ic_launcher.png'))).toEqual(blue);
    expect(sample(read(android + 'ic_launcher_foreground.png'))).toEqual(blue);
    expect(sample(read(android + 'ic_launcher_background.png'))).toEqual([255, 153, 0, 255]);
    expect(sample(read(android + 'ic_launcher_monochrome.png'))[3]).toBe(0);
    expect(sample(read(android + 'ic_launcher_monochrome.png'), 0.75)).toEqual([255, 255, 255, 255]);

    for (const path of ['windows/icon.ico', 'macos/icon.icns']) {
      const file = read(path);
      const entries = path.endsWith('.ico')
        ? await Effect.runPromise(decodeIco(file))
        : await Effect.runPromise(decodeIcns(file));
      const entry = entries.find(({ width }) => width === 128);
      if (!entry) {
        throw new Error('Missing 128px entry in ' + path);
      }
      expect(sample(file.subarray(entry.offset, entry.offset + entry.byteLength))).toEqual(green);
    }
    // Same primary, different Dark assignments. A cache keyed on the primary alone would merge these.
    for (const [target, dark] of [
      ['ios', /^srgb:0\.0+,0\.0+,1\.0+,1\.0+$/],
      ['macos', /^srgb:1\.0+,0\.0+,0\.0+,1\.0+$/],
    ] as const) {
      const icon = JSON.parse(new TextDecoder().decode(read(target + '/AppIcon.icon/icon.json')));
      expect(icon.groups).toMatchObject([
        { layers: [{ fill: { solid: expect.stringMatching(/^srgb:0\.0+,1\.0+,0\.0+,1\.0+$/) } }] },
        { layers: [{ fill: { solid: expect.stringMatching(dark) } }] },
      ]);
    }
  }, 30_000);

  it('applies variant-only styles to linked artwork even when layer IDs are generated', async () => {
    const resolved = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          layers: [{ type: 'image', src: 'mark.svg', effects: { glass: false } }],
          variants: { painted: { name: 'Painted', layers: { 'layer-1': { styles: { 0: '#00FF00' } } } } },
          targets: {},
          output: {
            exports: [
              { file: 'base.png', size: 64 },
              { file: 'painted.png', size: 64, variant: 'painted' },
            ],
          },
        },
        new Map([['mark.svg', '<svg viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#FF0000"/></svg>']]),
      ),
    );
    const { files } = await Effect.runPromise(buildIconsInMemory({ resolved, imageEngine: SharpImageEngine }));
    expect(sample(files.get('base.png')!)).toEqual(red);
    expect(sample(files.get('painted.png')!)).toEqual(green);
  }, 30_000);

  it('accepts Default as the explicit Apple Dark assignment without extra variants', async () => {
    const resolved = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          schemaVersion: 1,
          recipe: { layers: [{ src: RingSvg, liquidGlass: { enabled: false } }] },
          targets: { ios: { dark: 'default' } },
        },
        new Map(),
      ),
    );
    const { files } = await Effect.runPromise(
      buildIconsInMemory({ resolved, targets: ['ios'], imageEngine: SharpImageEngine }),
    );
    expect(files.has('ios/AppIcon.appiconset/icon-dark-1024.png')).toBe(true);
  }, 30_000);

  it('does not assign variants based on their names or on scratch editor state', async () => {
    const source = await Effect.runPromise(
      resolveRecipeFromMemory({ ...recipe, targets: { ios: {}, android: {}, web: {} } }, new Map()),
    );
    const resolved = await Effect.runPromise(
      resolveRecipeFromMemory(
        JSON.stringify({
          ...source.config,
          dark: source.config.variants?.blue?.design,
          androidThemed: 'logo',
          monoLayers: [{ visible: true }],
        }),
        new Map(),
      ),
    );
    expect(validateResolvedRecipe(resolved).monochrome.enabled).toBe(false);
    const { files } = await Effect.runPromise(buildIconsInMemory({ resolved, imageEngine: SharpImageEngine }));
    expect(new TextDecoder().decode(files.get('web/favicon.svg'))).toBe(RingSvg);
    expect([...files.keys()].some((path) => /icon-dark|monochrome/.test(path))).toBe(false);
  }, 30_000);
});
