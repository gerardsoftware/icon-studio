import { Effect } from 'effect';

import { PackageError } from '#errors';
import type { RenderError } from '#errors';
import { selectTargetDesign } from '#recipe/variants';
import { composeVectorFavicon } from '#recipe/svg';
import { MasterSize, createPngFile, createTextFile } from './files.ts';
import { decodeIco, encodeIco } from './ico.ts';
import type { PackagedFile, PackagerContext, PackagerResult } from './types.ts';

export const FaviconIcoSizes = [16, 32, 48] as const;
export const PwaIconSizes = [192, 512] as const;
export const AppleTouchIconSize = 180;
/** The PWA maskable safe zone is a circle of 40% radius, so the foreground shrinks to 80% of the canvas. */
export const MaskableForegroundScale = 0.8;

// Raster images inside an SVG, which would make `favicon.svg` a bitmap in disguise.
const EmbeddedRaster = /data:image\/(?:png|jpe?g|gif|webp|bmp)/i;

/** True when an SVG embeds a PNG, JPEG, GIF, WebP or BMP data URL instead of drawing with vector shapes. */
export function hasEmbeddedRaster(svg: string): boolean {
  return EmbeddedRaster.test(svg);
}

/**
 * Emits `web/favicon.svg` (vector), `favicon-16.png`, `favicon-32.png` and a 16/32/48 `favicon.ico`.
 * An `assets.favicon` SVG is rasterized directly for small-size legibility; otherwise the PNGs are reduced
 * from the rendered 1024px master.
 */
export const packageFavicon = Effect.fn('packageFavicon')(function* (
  ctx: PackagerContext,
): Effect.fn.Return<PackagerResult, PackageError | RenderError> {
  const composed = composeVectorFavicon(ctx.resolved);
  const embeddedRaster = hasEmbeddedRaster(composed.svg);
  const explicit = selectTargetDesign(ctx.resolved, 'web').assets.favicon;
  if (explicit && embeddedRaster) {
    return yield* Effect.fail(
      new PackageError({
        target: 'web',
        message: 'favicon.svg would embed a raster image; set assets.favicon to an SVG drawn with vector shapes only',
      }),
    );
  }

  const vector = !composed.omittedRaster && !embeddedRaster;
  const rasterize = yield* (() => {
    if (explicit) {
      return Effect.succeed((size: number) => ctx.images.renderSvgToPng(explicit.content, size, { alpha: 'preserve' }));
    }
    return Effect.map(
      ctx.render({ target: 'web', size: MasterSize }),
      (master) => (size: number) => ctx.images.downsamplePng(master, size, { alpha: 'preserve' }),
    );
  })();
  const pngs = yield* Effect.forEach(FaviconIcoSizes, (size) => Effect.map(rasterize(size), (png) => ({ size, png })));

  const ico = yield* encodeIco(pngs);
  const decoded = yield* decodeIco(ico);
  const decodedSizes = decoded.map((entry) => entry.width);
  if (decodedSizes.join() !== FaviconIcoSizes.join()) {
    return yield* Effect.fail(
      new PackageError({ target: 'web', message: `favicon.ico decodes to sizes ${decodedSizes.join(', ')}` }),
    );
  }

  const files = [
    ...(vector ? [createTextFile('web/favicon.svg', 'web', 'svg', composed.svg)] : []),
    ...pngs
      .filter((entry) => entry.size !== 48)
      .map((entry) => createPngFile(`web/favicon-${entry.size}.png`, 'web', entry.png, entry.size, 'preserve')),
    { path: 'web/favicon.ico', target: 'web', format: 'ico', bytes: ico, width: 48, height: 48 } as const,
  ];
  return {
    files,
    warnings: vector ? composed.warnings : ['favicon: exported PNG and ICO because the artwork includes raster images'],
  };
});

/**
 * Emits PWA icons: `icon-192.png` and `icon-512.png` (purpose `any`, alpha kept), opaque full-bleed
 * `maskable-192.png` and `maskable-512.png` with the foreground inside the safe circle, a 180px opaque
 * `apple-touch-icon.png`, and an optional `manifest.webmanifest`.
 */
export const packagePwa = Effect.fn('packagePwa')(function* (
  ctx: PackagerContext,
): Effect.fn.Return<PackagerResult, PackageError | RenderError> {
  const standard = yield* ctx.render({ target: 'pwa', size: MasterSize, slot: 'standard' });
  const maskable = yield* ctx.render({
    target: 'pwa',
    size: MasterSize,
    enclosure: 'square',
    defaultForegroundScale: MaskableForegroundScale,
    slot: 'maskable',
  });
  const touch = yield* ctx.render({ target: 'pwa', size: MasterSize, enclosure: 'square', slot: 'appleTouch' });

  const icons = yield* Effect.forEach(PwaIconSizes, (size) =>
    Effect.map(ctx.images.downsamplePng(standard, size, { alpha: 'preserve' }), (png) =>
      createPngFile(`web/icon-${size}.png`, 'pwa', png, size, 'preserve'),
    ),
  );
  const maskables = yield* Effect.forEach(PwaIconSizes, (size) =>
    Effect.map(ctx.images.downsamplePng(maskable, size, { alpha: 'opaque' }), (png) =>
      createPngFile(`web/maskable-${size}.png`, 'pwa', png, size, 'opaque'),
    ),
  );
  const appleTouch = yield* ctx.images.downsamplePng(touch, AppleTouchIconSize, { alpha: 'opaque' });

  const files = [
    ...icons,
    ...maskables,
    createPngFile('web/apple-touch-icon.png', 'pwa', appleTouch, AppleTouchIconSize, 'opaque'),
  ];
  if (ctx.resolved.config.targets?.pwa?.manifest) {
    const template = ctx.resolved.pwaManifest;
    const name = template?.name ?? ctx.resolved.recipe.name ?? 'App';
    const manifest = {
      name,
      short_name: name,
      start_url: '/',
      display: 'standalone',
      ...template,
      icons: [...icons, ...maskables].map((file) => ({
        src: file.path.slice('web/'.length),
        sizes: `${file.width}x${file.height}`,
        type: 'image/png',
        purpose: icons.includes(file) ? 'any' : 'maskable',
      })),
    };
    files.push(createTextFile('web/manifest.webmanifest', 'pwa', 'json', JSON.stringify(manifest, null, 2) + '\n'));
  }
  return { files, warnings: [] };
});

/**
 * Builds `web/head.html`: the `<link>` tags for whichever favicon and PWA files were emitted. The favicon and
 * PWA targets can build separately, so the snippet is written after both.
 */
export function createWebHead(files: ReadonlyArray<PackagedFile>, pwaPrefix = '/'): PackagedFile | undefined {
  const paths = new Set(files.map((file) => file.path));
  const links = [
    paths.has('web/favicon.ico') && '<link rel="icon" href="/favicon.ico" sizes="48x48">',
    paths.has('web/favicon.svg') && '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
    paths.has('web/favicon-32.png') && '<link rel="icon" href="/favicon-32.png" type="image/png" sizes="32x32">',
    paths.has('web/favicon-16.png') && '<link rel="icon" href="/favicon-16.png" type="image/png" sizes="16x16">',
    paths.has('web/apple-touch-icon.png') && `<link rel="apple-touch-icon" href="${pwaPrefix}apple-touch-icon.png">`,
    paths.has('web/manifest.webmanifest') && `<link rel="manifest" href="${pwaPrefix}manifest.webmanifest">`,
  ].filter((link): link is string => typeof link === 'string');
  if (links.length === 0) {
    return undefined;
  }
  const target = paths.has('web/favicon.ico') ? 'web' : 'pwa';
  return createTextFile(
    'web/head.html',
    target,
    'html',
    `${links.map((link) => link.replace(/>$/u, ' />')).join('\n')}\n`,
  );
}
