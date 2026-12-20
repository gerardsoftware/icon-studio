import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  AndroidDensities,
  IosIconSlots,
  MacosIcnsChunks,
  SharpImageEngine,
  WindowsIcoSizes,
  buildDefinition,
  createRendererSession,
  decodeIco,
  decodeIcns,
  decodePng,
  encodePng,
  initIconProject,
  inspectPng,
  previewIcon,
  runDoctor,
  validateIcon,
} from '@icon-studio/core';
import type { BuildManifest, IconConfigV1, RendererSession, TargetName } from '@icon-studio/core';
import { Effect, Schema } from 'effect';
import { afterAll, beforeAll, describe, expect, it } from 'vite-plus/test';

import { GlyphSvg, RingSvg, runFailure, writeProject } from './helpers.ts';

const Slow = 60_000;

const BackgroundSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <rect width="1024" height="1024" fill="#204080"/>
</svg>`;

const SilhouetteSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <circle cx="512" cy="512" r="300" fill="#FFFFFF"/>
</svg>`;

const FaviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="#204080"/><circle cx="32" cy="32" r="18" fill="#FFFFFF"/>
</svg>`;

/** A recipe background plate and one SVG symbol. */
const MinimalConfig: IconConfigV1 = {
  schemaVersion: 1,
  androidThemed: 'off',
  targets: { pwa: { manifest: true } },
  recipe: { name: 'Minimal', background: { hue: 200 }, layers: [{ name: 'Symbol', src: 'symbol.svg' }] },
};

/** Several glass layers with explicit background, favicon and monochrome assets. */
const GlassConfig: IconConfigV1 = {
  schemaVersion: 1,
  targets: { pwa: { manifest: true } },
  recipe: {
    name: 'Glass',
    layers: [
      {
        name: 'Symbol',
        src: 'symbol.svg',
        layout: { scale: 60 },
        liquidGlass: { refraction: { enabled: true }, blur: { enabled: true, value: 40 }, specular: true },
      },
      { name: 'Accent', src: 'accent.svg', opacity: 80 },
    ],
  },
  assets: {
    background: 'background.svg',
    favicon: 'favicon.svg',
    monochrome: 'monochrome.svg',
    foregroundLayer: 'Symbol',
  },
};

let session: RendererSession;
let minimalRecipe: string;
let glassRecipe: string;
let fixturesDir: string;

// `writeProject` directories are removed after each test, so the shared fixtures get their own directory.
async function writeFixture(name: string, files: Readonly<Record<string, string>>) {
  const dir = path.join(fixturesDir, name);
  await mkdir(dir);
  await Promise.all(Object.entries(files).map(([file, content]) => writeFile(path.join(dir, file), content)));
  return dir;
}

beforeAll(async () => {
  fixturesDir = await mkdtemp(path.join(os.tmpdir(), 'icon-studio-pipeline-'));
  const minimalDir = await writeFixture('minimal', {
    'icon.json': JSON.stringify(MinimalConfig),
    'symbol.svg': GlyphSvg,
  });
  const glassDir = await writeFixture('glass', {
    'icon.json': JSON.stringify(GlassConfig),
    'background.svg': BackgroundSvg,
    'symbol.svg': GlyphSvg,
    'accent.svg': RingSvg,
    'favicon.svg': FaviconSvg,
    'monochrome.svg': SilhouetteSvg,
  });
  minimalRecipe = path.join(minimalDir, 'icon.json');
  glassRecipe = path.join(glassDir, 'icon.json');
  session = createRendererSession(SharpImageEngine);
}, Slow);

afterAll(async () => {
  if (fixturesDir) {
    await rm(fixturesDir, { recursive: true, force: true });
  }
});

async function build(recipePath: string, targets?: ReadonlyArray<TargetName>) {
  const outDir = path.join(path.dirname(recipePath), `icons-${randomUUID()}`);
  const result = await Effect.runPromise(
    buildDefinition({ recipe: recipePath }, { dir: outDir, session, only: targets }),
  );
  return { outDir, result };
}

const WebManifestSchema = Schema.Struct({
  name: Schema.String,
  short_name: Schema.String,
  start_url: Schema.String,
  display: Schema.String,
  icons: Schema.Array(Schema.Struct({ src: Schema.String, purpose: Schema.String })),
});

const ContentsSchema = Schema.Struct({
  images: Schema.Array(
    Schema.Struct({ filename: Schema.String, size: Schema.String, scale: Schema.optionalKey(Schema.String) }),
  ),
});

async function listFiles(dir: string): Promise<ReadonlyArray<string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .toSorted();
}

function read(outDir: string, file: string) {
  return readFile(path.join(outDir, file));
}

/** Checks the in-memory manifest and every artifact it lists against the bytes, size and alpha policy on disk. */
async function verifyArtifacts(outDir: string, manifest: BuildManifest) {
  expect(await listFiles(outDir)).toEqual(
    [...manifest.artifacts.map((artifact) => artifact.path), '.icon-studio-cache.json'].toSorted(),
  );
  await Promise.all(
    manifest.artifacts.map(async (artifact) => {
      const bytes = await read(outDir, artifact.path);
      expect(artifact.bytes).toBe(bytes.length);
      expect(artifact.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
      if (artifact.format !== 'png') {
        return;
      }
      const png = await Effect.runPromise(inspectPng(bytes));
      expect([artifact.path, png.width, png.height]).toEqual([artifact.path, artifact.width, artifact.height]);
      if (artifact.alpha === 'opaque') {
        expect([artifact.path, png.isOpaque, png.hasAlpha]).toEqual([artifact.path, true, false]);
      } else {
        expect([artifact.path, png.hasAlpha]).toEqual([artifact.path, true]);
      }
    }),
  );
  return manifest;
}

/** Checks the platform-specific structure of a build with every target. */
async function verifyFullBuild(outDir: string, manifest: BuildManifest) {
  expect(manifest.targets).toEqual(['web', 'pwa', 'android', 'ios', 'windows', 'macos']);
  expect(manifest.recipePath).toBe('../icon.json');
  expect(manifest.renderer.renderer).toBe('open-pencil-skia');
  expect(manifest.appleIconCompatibility?.xcode).toMatch(/^xcode-2[67]\+$/);
  expect(manifest.integration.join('\n')).toMatch(/AppIcon\.appiconset/);
  // Distinct renders only: the export and identical variants are shared across targets.
  expect(new Set(manifest.variants.map((variant) => variant.variantKey)).size).toBe(manifest.variants.length);

  const faviconSvg = (await read(outDir, 'web/favicon.svg')).toString('utf8');
  expect(faviconSvg).toMatch(/^<svg|<\?xml/);
  expect(faviconSvg).not.toMatch(/data:image\/(png|jpe?g|gif|webp)/i);
  const favicon = await Effect.runPromise(decodeIco(await read(outDir, 'web/favicon.ico')));
  expect(favicon.map((entry) => entry.width)).toEqual([16, 32, 48]);
  const windows = await Effect.runPromise(decodeIco(await read(outDir, 'windows/icon.ico')));
  expect(windows.map((entry) => entry.width)).toEqual([...WindowsIcoSizes]);
  const icns = await Effect.runPromise(decodeIcns(await read(outDir, 'macos/icon.icns')));
  expect(icns.map((entry) => entry.type)).toEqual([...MacosIcnsChunks]);

  const head = (await read(outDir, 'web/head.html')).toString('utf8');
  expect(head).toMatch(/favicon\.svg/);
  expect(head).toMatch(/apple-touch-icon\.png/);
  expect(head).toContain('rel="manifest" href="/manifest.webmanifest"');
  const webManifest = Schema.decodeUnknownSync(WebManifestSchema)(
    JSON.parse((await read(outDir, 'web/manifest.webmanifest')).toString('utf8')),
  );
  expect(webManifest).toMatchObject({
    name: manifest.iconName,
    short_name: manifest.iconName,
    start_url: '/',
    display: 'standalone',
  });
  await Promise.all(webManifest.icons.map((icon) => read(outDir, `web/${icon.src}`)));
  expect(webManifest.icons.map((icon) => icon.purpose).toSorted()).toEqual(['any', 'any', 'maskable', 'maskable']);

  const contents = Schema.decodeUnknownSync(ContentsSchema)(
    JSON.parse((await read(outDir, 'ios/AppIcon.appiconset/Contents.json')).toString('utf8')),
  );
  expect(contents.images).toHaveLength(IosIconSlots.length);
  await Promise.all(
    contents.images.map(async (image) => {
      const png = await Effect.runPromise(inspectPng(await read(outDir, `ios/AppIcon.appiconset/${image.filename}`)));
      const expected = Math.round(Number.parseFloat(image.size) * Number.parseFloat(image.scale ?? '1'));
      expect([image.filename, png.width, png.isOpaque]).toEqual([image.filename, expected, true]);
    }),
  );

  await Promise.all(
    ['ios', 'macos'].map(async (platform) => {
      const iconJson: unknown = JSON.parse((await read(outDir, `${platform}/AppIcon.icon/icon.json`)).toString('utf8'));
      expect(iconJson).toBeTypeOf('object');
      const files = await listFiles(path.join(outDir, platform, 'AppIcon.icon'));
      expect(files.some((file) => /^Assets\/.+\.svg$/.test(file))).toBe(true);
    }),
  );

  const xml = (await read(outDir, 'android/res/mipmap-anydpi-v26/ic_launcher.xml')).toString('utf8');
  const mipmapNames = [...xml.matchAll(/@mipmap\/(\w+)/g)].map((match) => match[1] ?? '');
  await Promise.all(
    mipmapNames.flatMap((name) =>
      AndroidDensities.map((density) => read(outDir, `android/res/mipmap-${density.name}/${name}.png`)),
    ),
  );
  const xxxhdpi = await Effect.runPromise(
    inspectPng(await read(outDir, 'android/res/mipmap-xxxhdpi/ic_launcher_round.png')),
  );
  expect(xxxhdpi.cornerAlpha).toEqual([0, 0, 0, 0]);
  return xml;
}

describe('initIconProject and validateIcon', () => {
  it('scaffolds a valid project and refuses to overwrite it', async () => {
    const directory = path.join(await writeProject({}), 'icon');
    const created = await Effect.runPromise(initIconProject({ directory, name: 'Starter' }));
    expect(created.files).toEqual(['icon.json', 'background.svg', 'symbol.svg', 'accent.svg']);

    const report = await Effect.runPromise(validateIcon({ recipePath: created.recipePath }));
    expect(report).toMatchObject({ iconName: 'Starter', favicon: { source: 'composed', vector: true } });
    expect(report.monochrome.ready).toBe(false);
    expect(report.layers.map((layer) => layer.name)).toEqual(['Symbol', 'Accent']);

    const error = await runFailure(initIconProject({ directory }));
    expect(error.message).toMatch(/already exist/);
    await Effect.runPromise(initIconProject({ directory, force: true }));
  });

  it('reports a recipe error', async () => {
    const dir = await writeProject({ 'icon.json': JSON.stringify({ schemaVersion: 1, recipe: { layers: 3 } }) });
    const error = await runFailure(validateIcon({ recipePath: path.join(dir, 'icon.json') }));
    expect(error._tag).toBe('RecipeError');
  });
});

describe('previewIcon', () => {
  it(
    'writes a single preview and a contact sheet',
    async () => {
      const outDir = await writeProject({});
      const single = await Effect.runPromise(
        previewIcon({ recipePath: glassRecipe, outPath: path.join(outDir, 'preview.png'), size: 256, session }),
      );
      expect([single.width, single.height]).toEqual([256, 256]);

      const sheet = await Effect.runPromise(
        previewIcon({
          recipePath: glassRecipe,
          outPath: path.join(outDir, 'nested', 'sheet.png'),
          contactSheet: true,
          session,
        }),
      );
      const png = await Effect.runPromise(inspectPng(await readFile(sheet.outPath)));
      expect(png.width).toBe(1280);
      expect(png.height).toBeGreaterThan(1000);
      expect((await readdir(outDir)).toSorted()).toEqual(['nested', 'preview.png']);
    },
    Slow,
  );
});

describe('runDoctor', () => {
  it('passes every required check on this machine', async () => {
    const report = await Effect.runPromise(runDoctor());
    expect(report.checks.map((check) => check.id)).toEqual(['node', 'sharp', 'liquid-glass', 'xcode']);
    expect(report.checks.filter((check) => check.status === 'fail')).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe('buildDefinition', () => {
  it(
    'builds every target from a minimal recipe',
    async () => {
      const { outDir, result } = await build(minimalRecipe);
      const manifest = await verifyArtifacts(outDir, result.manifest);
      expect(manifest.iconName).toBe('Minimal');
      const xml = await verifyFullBuild(outDir, manifest);
      expect(xml).not.toContain('<monochrome');
      expect(manifest.artifacts.some(({ path }) => path.includes('ic_launcher_monochrome'))).toBe(false);
      expect(manifest.artifacts.some(({ path }) => path.includes('icon-dark'))).toBe(false);
    },
    Slow,
  );

  it(
    'builds every target from a multi-layer glass recipe with explicit assets',
    async () => {
      const { outDir, result } = await build(glassRecipe);
      const manifest = await verifyArtifacts(outDir, result.manifest);
      const xml = await verifyFullBuild(outDir, manifest);
      expect(xml).toMatch(/ic_launcher_monochrome/);
      // An explicit favicon asset is copied as-is.
      expect((await read(outDir, 'web/favicon.svg')).toString('utf8')).toBe(FaviconSvg);
    },
    Slow,
  );

  it(
    'packages an uploaded logo, an authored Dark design and an opt-in Android mask',
    async () => {
      const logo = new Uint8Array(16 * 16 * 4);
      for (let y = 2; y < 14; y++) {
        for (let x = 2; x < 14; x++) {
          const index = (y * 16 + x) * 4;
          logo.set([243, 110, 30, 255], index);
        }
      }
      const plate = new Uint8Array(8 * 12 * 4);
      for (let index = 0; index < plate.length; index += 4) {
        plate.set([25, 28, 77, 255], index);
      }
      const config: IconConfigV1 = {
        schemaVersion: 1,
        recipe: {
          name: 'Logo',
          background: { colors: ['#FFEECC', '#FFEECC'] },
          layers: [{ name: 'Logo', src: 'logo.png', layout: { scale: 90 }, liquidGlass: { enabled: false } }],
        },
        dark: {
          recipe: {
            layers: [{ name: 'Logo', src: 'dark.svg', liquidGlass: { enabled: false } }],
          },
          assets: { background: 'dark-plate.png' },
        },
        assets: { foregroundLayer: 'Logo', monochrome: 'custom.svg' },
        targets: { android: { foregroundScale: 1.09 } },
        androidThemed: 'logo',
      };
      const directory = await writeProject({
        'icon.json': JSON.stringify(config),
        'logo.png': encodePng(logo, 16, 16),
        'dark.svg': SilhouetteSvg,
        'dark-plate.png': encodePng(plate, 8, 12),
        'custom.svg': GlyphSvg,
      });
      const { outDir } = await build(path.join(directory, 'icon.json'), ['ios', 'android', 'web']);

      const icon: unknown = JSON.parse((await read(outDir, 'ios/AppIcon.icon/icon.json')).toString('utf8'));
      expect(icon).toMatchObject({
        'fill-specializations': [{ value: expect.any(Object) }, { appearance: 'dark', value: expect.any(Object) }],
        groups: [
          {
            'hidden-specializations': [{ value: false }, { appearance: 'dark', value: true }],
            layers: [{ 'image-name': 'Logo.png' }],
          },
          {
            'hidden-specializations': [{ value: true }, { appearance: 'dark', value: false }],
            layers: [{ 'image-name': 'Dark Logo.svg' }],
          },
          {
            'hidden-specializations': [{ value: true }, { appearance: 'dark', value: false }],
            layers: [{ 'image-name': 'Dark Background.png' }],
          },
        ],
      });
      expect(await read(outDir, 'ios/AppIcon.icon/Assets/Dark Background.png')).toBeDefined();

      const catalog: unknown = JSON.parse(
        (await read(outDir, 'ios/AppIcon.appiconset/Contents.json')).toString('utf8'),
      );
      expect(catalog).toMatchObject({
        images: [
          { filename: 'icon-1024.png', size: '1024x1024' },
          {
            filename: 'icon-dark-1024.png',
            size: '1024x1024',
            appearances: [{ appearance: 'luminosity', value: 'dark' }],
          },
        ],
      });
      const dark = decodePng(await read(outDir, 'ios/AppIcon.appiconset/icon-dark-1024.png'));
      expect(dark.data.slice(0, 4)).toEqual(Uint8ClampedArray.of(0, 0, 0, 0));
      const center = (512 * dark.width + 512) * 4;
      expect(dark.data.slice(center, center + 4)).toEqual(Uint8ClampedArray.of(255, 255, 255, 255));

      const themed = decodePng(await read(outDir, 'android/res/mipmap-xxxhdpi/ic_launcher_monochrome.png'));
      const middle = (216 * themed.width + 216) * 4;
      expect(themed.data.slice(middle, middle + 4)).toEqual(Uint8ClampedArray.of(255, 255, 255, 255));
      expect(themed.data[3]).toBe(0);
      // The opaque center spans 75% of a 90% layer at 1.09× inside the 264px adaptive safe zone.
      const foreground = decodePng(await read(outDir, 'android/res/mipmap-xxxhdpi/ic_launcher_foreground.png'));
      for (const layer of [foreground, themed]) {
        const row = layer.data.slice(216 * layer.width * 4, 217 * layer.width * 4);
        const width = row.filter((value, index) => index % 4 === 3 && value >= 128).length;
        expect(Math.abs(width - 264 * 0.9 * 0.75 * 1.09)).toBeLessThan(3);
      }
      const adaptive = (await read(outDir, 'android/res/mipmap-anydpi-v26/ic_launcher.xml')).toString('utf8');
      expect(adaptive).toContain('ic_launcher_monochrome');

      const favicon = decodePng(await read(outDir, 'web/favicon-32.png'));
      expect(favicon.data.slice((16 * 32 + 16) * 4, (16 * 32 + 17) * 4)).toEqual(
        Uint8ClampedArray.of(243, 110, 30, 255),
      );
      const head = (await read(outDir, 'web/head.html')).toString('utf8');
      expect(head).toContain('favicon-32.png');
      expect(head).not.toContain('favicon.svg');
    },
    Slow,
  );

  it(
    'emits only the requested targets',
    async () => {
      const cases: ReadonlyArray<readonly [ReadonlyArray<TargetName>, ReadonlyArray<string>]> = [
        [['web'], ['web/favicon-16.png', 'web/favicon-32.png', 'web/favicon.ico', 'web/favicon.svg', 'web/head.html']],
        [
          ['pwa'],
          [
            'web/apple-touch-icon.png',
            'web/head.html',
            'web/icon-192.png',
            'web/icon-512.png',
            'web/manifest.webmanifest',
            'web/maskable-192.png',
            'web/maskable-512.png',
          ],
        ],
      ];
      await Promise.all(
        cases.map(async ([targets, expected]) => {
          const { outDir, result } = await build(glassRecipe, targets);
          await verifyArtifacts(outDir, result.manifest);
          expect(await listFiles(outDir)).toEqual(['.icon-studio-cache.json', ...expected].toSorted());
        }),
      );

      const { outDir, result } = await build(glassRecipe, ['pwa', 'android', 'web', 'pwa']);
      await verifyArtifacts(outDir, result.manifest);
      expect(result.manifest.targets).toEqual(['web', 'pwa', 'android']);
      const roots = new Set((await listFiles(outDir)).map((file) => file.split('/')[0] ?? ''));
      expect([...roots].toSorted()).toEqual(['.icon-studio-cache.json', 'android', 'web']);
      expect(result.manifest.appleIconCompatibility).toBeNull();
    },
    Slow,
  );

  it(
    'respects favicon disablement and per-target Apple .icon overrides and SVG plates',
    async () => {
      const config: IconConfigV1 = {
        ...GlassConfig,
        targets: {
          web: { enabled: false },
          macos: { layerOverrides: { Accent: { visible: false } } },
        },
      };
      const dir = await writeFixture('overrides', {
        'icon.json': JSON.stringify(config),
        'background.svg': BackgroundSvg,
        'symbol.svg': GlyphSvg,
        'accent.svg': RingSvg,
        'favicon.svg': FaviconSvg,
        'monochrome.svg': SilhouetteSvg,
      });
      const { outDir, result } = await build(path.join(dir, 'icon.json'));

      expect(result.manifest.targets).toEqual(['pwa', 'android', 'ios', 'windows', 'macos']);
      expect(result.files.some((file) => file.path.includes('favicon'))).toBe(false);

      const IconDocumentSchema = Schema.Struct({
        groups: Schema.Array(
          Schema.Struct({
            hidden: Schema.Boolean,
            layers: Schema.Array(Schema.Struct({ name: Schema.optionalKey(Schema.String) })),
          }),
        ),
      });
      const iosIcon = Schema.decodeUnknownSync(IconDocumentSchema)(
        JSON.parse((await read(outDir, 'ios/AppIcon.icon/icon.json')).toString('utf8')),
      );
      const macosIcon = Schema.decodeUnknownSync(IconDocumentSchema)(
        JSON.parse((await read(outDir, 'macos/AppIcon.icon/icon.json')).toString('utf8')),
      );
      // Both include the wrapper's Background.svg plate as a bottom layer; macOS hides Accent.
      expect(iosIcon.groups.some((group) => group.layers.some((layer) => layer.name === 'Background'))).toBe(true);
      const iosAccent = iosIcon.groups.find((group) => group.layers.some((layer) => layer.name === 'Accent'));
      const macosAccent = macosIcon.groups.find((group) => group.layers.some((layer) => layer.name === 'Accent'));
      expect(iosAccent?.hidden).toBe(false);
      expect(macosAccent?.hidden).toBe(true);
    },
    Slow,
  );
});
