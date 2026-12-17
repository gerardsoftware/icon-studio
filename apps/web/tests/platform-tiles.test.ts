import { SharpImageEngine } from '@icon-studio/core';
import {
  buildIconsInMemory,
  encodePng,
  decodePng,
  outputDirectories,
  resolveRecipeFromMemory,
  validateResolvedRecipe,
} from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';

import { assignmentLabels, tileVariant, transparentVariant, variantOptions } from '#engine/assignments';
import { groupPlatformTiles, plannedTiles, previewPath } from '#engine/platform-layout';
import { customTiles, platformTiles } from '#engine/platform-tiles';
import { getPreset } from '#presets/presets';
import { renderFilename } from '#studio/preview-actions';

const glass = getPreset('glass-layers');
if (!glass) {
  throw new Error('Missing Glass Layers fixture');
}
const files = new Map(Object.entries(glass.files));
const config = {
  ...glass.config,
  variants: {
    night: { name: 'Night', design: { recipe: glass.config.recipe, assets: glass.config.assets } },
    themed: { name: 'Outline', type: 'monochrome' },
  },
  targets: { ...glass.config.targets, ios: { dark: 'night' }, android: { monochrome: 'themed' } },
};

describe('Platforms', () => {
  it('maps cached preview images to the same folders as the downloaded ZIP', async () => {
    const resolved = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          background: { fill: '#0000FF' },
          layers: [{ id: 'dot', type: 'ellipse', width: 512, height: 512, fill: '#FF0000', effects: { glass: false } }],
          targets: { web: {}, pwa: {} },
        },
        new Map(),
      ),
    );
    const canonical = await Effect.runPromise(buildIconsInMemory({ resolved, imageEngine: SharpImageEngine }));
    const output = { dir: '../local-build', targets: { web: '.', pwa: 'public/icons' } };
    const project = { ...resolved, config: { ...resolved.config, output } };
    const build = await Effect.runPromise(buildIconsInMemory({ resolved: project, imageEngine: SharpImageEngine }));
    const archive = unzipSync(build.zip);
    const directories = outputDirectories(output.targets);
    const paths = new Set<string>();
    for (const target of canonical.manifest.targets) {
      for (const tile of platformTiles(target, canonical)) {
        for (const file of tile.images) {
          const path = previewPath(tile, file.path, directories[target]);
          paths.add(path);
          expect(archive[path], path).toBeDefined();
        }
      }
    }
    expect(paths).toContain('favicon.ico');
    expect(paths).toContain('public/icons/icon-512.png');
    expect(new TextDecoder().decode(archive['head.html'])).toContain('/public/icons/apple-touch-icon.png');
  }, 30_000);

  it('shows the exported files and embedded images, with launcher simulations kept separate', async () => {
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(JSON.stringify(config), files));
    const build = await Effect.runPromise(buildIconsInMemory({ resolved, imageEngine: SharpImageEngine }));
    const archive = unzipSync(build.zip);
    const tiles = build.manifest.targets.flatMap((target) => platformTiles(target, build));
    const report = validateResolvedRecipe(resolved);
    const planned = build.manifest.targets.flatMap((target) => plannedTiles(target, resolved.config, report));
    expect(tiles.map(({ images: _images, ...metadata }) => metadata)).toEqual(planned);
    const previews = tiles.flatMap((tile) => (tile.simulation ? [] : tile.images));
    const paths = new Set(previews.map((file) => file.path));
    expect(paths).toEqual(
      new Set(Object.keys(archive).filter((path) => !path.includes('.icon/') && /\.(png|ico|icns|svg)$/.test(path))),
    );
    for (const file of previews) {
      const contents = archive[file.path];
      expect(contents).toBeDefined();
      const actual = Buffer.from(await file.image.arrayBuffer());
      const expected = Buffer.from(contents ?? []);
      if (/\.(icns|ico)$/.test(file.path)) {
        expect(expected.includes(actual), file.path).toBe(true);
        expect(decodePng(actual).width).toBe(file.size);
      } else {
        expect(expected.equals(actual), file.path).toBe(true);
      }
    }
    const sizes = (path: string) => previews.flatMap((file) => (file.path === path ? [file.size] : []));
    expect(sizes('web/favicon.ico')).toEqual([48, 32, 16]);
    expect(sizes('windows/icon.ico')).toEqual([256, 128, 64, 48, 32, 24, 16]);
    expect(sizes('macos/icon.icns')).toHaveLength(11);
    expect(report.favicon.glass).toBe(true);
    expect(report.warnings.join(' ')).not.toContain('web/favicon.svg');
    expect(tiles.filter((tile) => tile.simulation).map((tile) => tile.id)).toEqual(['adaptive', 'themed']);
    expect(tiles.find((tile) => tile.id === 'favicon-ico')?.images.map(renderFilename)).toEqual([
      'favicon-48.png',
      'favicon-32.png',
      'favicon-16.png',
    ]);
    const icns = tiles.find((tile) => tile.id === 'macos')?.images.map(renderFilename);
    expect(icns?.[0]).toBe('icon-1024@2x.png');
    expect(new Set(icns).size).toBe(11);
    for (const tile of tiles.filter((tile) => tile.simulation)) {
      const file = tile.images[0];
      if (!file) {
        throw new Error('Missing launcher simulation');
      }
      expect(renderFilename(file)).toBe(`android-${tile.id}-simulation.png`);
      const { data, width } = decodePng(new Uint8Array(await file.image.arrayBuffer()));
      expect(data[3]).toBe(0);
      expect(data[4 * ((width / 2) * width + width / 2) + 3]).toBe(255);
    }
    expect(groupPlatformTiles(tiles).map(({ target, cards }) => [target, cards.map((card) => card.id)])).toEqual([
      ['web', ['favicon-svg', 'favicon-png', 'favicon-ico']],
      ['pwa', ['standard', 'maskable', 'touch']],
      ['android', ['legacy', 'round', 'background', 'foreground', 'monochrome', 'adaptive', 'themed']],
      ['ios', ['ios', 'ios-dark']],
      ['windows', ['windows']],
      ['macos', ['macos']],
    ]);
    expect(decodePng(archive['ios/AppIcon.appiconset/icon-dark-1024.png'] ?? new Uint8Array()).data[3]).toBe(0);
  }, 120_000);

  it('exports the same white silhouette for visible Mono layers regardless of layer opacity and fill', async () => {
    const source =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><circle cx="512" cy="512" r="92" fill="#00F"/></svg>';
    const config = {
      schemaVersion: 1,
      recipe: {
        layers: [-25, 0, 25].map((x, i) => ({
          name: 'Layer ' + i,
          src: source,
          opacity: i === 0 ? 0 : 40,
          layout: { x, scale: 100 },
          fill: { type: 'solid', color: '#FF0000' },
          liquidGlass: { enabled: false },
        })),
      },
      variants: {
        logo: { name: 'Logo', type: 'monochrome', monoLayers: [{}, { visible: false }, { layout: { x: 30 } }] },
      },
      targets: { android: { monochrome: 'logo' } },
    };
    const resolved = await Effect.runPromise(resolveRecipeFromMemory(JSON.stringify(config), new Map()));
    const build = await Effect.runPromise(
      buildIconsInMemory({ resolved, targets: ['android'], imageEngine: SharpImageEngine }),
    );
    const mask = decodePng(
      build.files.get('android/res/mipmap-xxxhdpi/ic_launcher_monochrome.png') ?? new Uint8Array(),
    );
    const pixel = (x: number) => mask.data.slice(4 * (216 * 432 + x), 4 * (216 * 432 + x + 1));
    const white = Uint8ClampedArray.of(255, 255, 255, 255);
    expect(pixel(150)).toEqual(white);
    expect(pixel(216)[3]).toBe(0);
    expect(pixel(311)).toEqual(white);
  }, 30_000);

  it('does not advertise a vector file for raster-only exports', async () => {
    const recipe = { layers: [{ src: 'logo.png', name: 'Logo', liquidGlass: { enabled: false } }] };
    const logo = encodePng(Uint8Array.of(0, 128, 255, 255), 1, 1);
    const resolved = await Effect.runPromise(
      resolveRecipeFromMemory(JSON.stringify(recipe), new Map([['logo.png', logo]])),
    );
    const build = await Effect.runPromise(
      buildIconsInMemory({ resolved, targets: ['web'], imageEngine: SharpImageEngine }),
    );
    expect(build.files.has('web/favicon.svg')).toBe(false);
    expect(plannedTiles('web', resolved.config, validateResolvedRecipe(resolved)).map((tile) => tile.id)).toEqual([
      'favicon-png',
      'favicon-ico',
    ]);
    expect(platformTiles('web', build).map((tile) => tile.id)).toEqual(['favicon-png', 'favicon-ico']);
  }, 30_000);

  it('reserves Dark and Material You previews only for assigned variants', () => {
    const unassigned = {
      ...glass.config,
      variants: { night: { name: 'Night', design: { recipe: glass.config.recipe } } },
      dark: { recipe: glass.config.recipe },
      androidThemed: 'logo' as const,
    };
    expect(plannedTiles('ios', unassigned, null).map(({ id }) => id)).toEqual(['ios']);
    expect(plannedTiles('android', unassigned, null).map(({ id }) => id)).toEqual([
      'legacy',
      'round',
      'background',
      'foreground',
      'adaptive',
    ]);
    const assigned = { ...unassigned, targets: { ios: { dark: 'default' } } };
    expect(plannedTiles('ios', assigned, null).map(({ id }) => id)).toEqual(['ios', 'ios-dark']);
  });

  it('matches each PWA and custom tile to its assigned artwork and keeps monochrome out of color choices', async () => {
    const resolved = await Effect.runPromise(
      resolveRecipeFromMemory(
        {
          $version: 1,
          background: { fill: '#0000FF' },
          layers: [{ id: 'dot', type: 'ellipse', width: 512, height: 512, fill: '#FF0000', effects: { glass: false } }],
          variants: {
            green: { name: 'Green', layers: { dot: { fill: '#00FF00' } } },
            logo: { name: 'Logo', background: { fill: 'transparent', fallback: '#FFFFFF' } },
            line: { name: 'Line Art', type: 'monochrome' },
          },
          targets: { pwa: { standard: 'logo', maskable: 'green', appleTouch: 'default' } },
          output: { exports: [{ file: 'mark.png', variant: 'green', size: 64 }] },
        },
        new Map(),
      ),
    );
    const { config } = resolved;
    expect(variantOptions(config).map(({ value }) => value)).toEqual(['default', 'green', 'logo']);
    expect(variantOptions(config, true)).toEqual([{ value: 'line', label: 'Line Art' }]);
    expect(transparentVariant(config, 'logo')).toBe(true);
    expect(transparentVariant(config, 'green')).toBe(false);
    expect(assignmentLabels(config, 'pwa')).toEqual(['Standard · Logo', 'Maskable · Green']);
    expect(assignmentLabels(config, 'custom')).toEqual(['Green']);
    const build = await Effect.runPromise(buildIconsInMemory({ resolved, imageEngine: SharpImageEngine }));
    const tiles = [...platformTiles('pwa', build), ...customTiles(config, build)];
    expect(tiles.map((tile) => tileVariant(config, tile))).toEqual(['logo', 'green', 'default', 'green']);
    const pixels = await Promise.all(
      tiles.map(async (tile) => {
        const file = tile.images[0]!;
        const { data, width } = decodePng(new Uint8Array(await file.image.arrayBuffer()));
        const center = ((width / 2) * width + width / 2) * 4;
        return [data[3], ...data.subarray(center, center + 3)];
      }),
    );
    expect(pixels).toEqual([
      [0, 255, 0, 0],
      [255, 0, 255, 0],
      [255, 255, 0, 0],
      [0, 0, 255, 0],
    ]);
  }, 30_000);
});
