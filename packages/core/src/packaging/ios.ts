import { Effect } from 'effect';

import { PackageError } from '#errors';
import type { RenderError } from '#errors';
import { hasDarkDesign } from '#recipe/variants';
import { packageAppleIconBundle } from './apple.ts';
import { MasterSize, createPngFile, createTextFile } from './files.ts';
import type { PackagedFile, PackagerContext, PackagerResult } from './types.ts';

/** Xcode's "All Sizes" iOS app icon slots: point size and scale. */
export const IosIconSlots = [
  { size: 20, scale: 2 },
  { size: 20, scale: 3 },
  { size: 29, scale: 2 },
  { size: 29, scale: 3 },
  { size: 38, scale: 2 },
  { size: 38, scale: 3 },
  { size: 40, scale: 2 },
  { size: 40, scale: 3 },
  { size: 60, scale: 2 },
  { size: 60, scale: 3 },
  { size: 64, scale: 2 },
  { size: 64, scale: 3 },
  { size: 68, scale: 2 },
  { size: 76, scale: 1 },
  { size: 76, scale: 2 },
  { size: 83.5, scale: 2 },
  { size: 1024, scale: 1 },
] as const;

const AppIconSetDir = 'ios/AppIcon.appiconset';

/**
 * Emits the native `ios/AppIcon.icon/` bundle and a legacy `ios/AppIcon.appiconset/` of opaque, unmasked,
 * full-bleed squares. iOS applies its own mask, so the PNGs must not bake one in.
 */
export const packageIos = Effect.fn('packageIos')(function* (
  ctx: PackagerContext,
): Effect.fn.Return<PackagerResult, PackageError | RenderError> {
  const bundle = yield* packageAppleIconBundle(ctx, 'ios', 'ios');
  if (hasDarkDesign(ctx.resolved, 'ios')) {
    const light = yield* ctx.render({ target: 'ios', size: MasterSize, enclosure: 'square', design: 'default' });
    // Apple's raster Dark slot uses an unmasked foreground over the launcher-provided background.
    const dark = yield* ctx.render({ target: 'ios', size: MasterSize, enclosure: 'transparent', design: 'dark' });
    const files = [
      createPngFile(
        `${AppIconSetDir}/icon-1024.png`,
        'ios',
        yield* ctx.images.downsamplePng(light, MasterSize, { alpha: 'opaque' }),
        MasterSize,
        'opaque',
      ),
      createPngFile(`${AppIconSetDir}/icon-dark-1024.png`, 'ios', dark, MasterSize, 'preserve'),
    ];
    const contents = {
      images: [
        { filename: 'icon-1024.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
        {
          filename: 'icon-dark-1024.png',
          idiom: 'universal',
          platform: 'ios',
          size: '1024x1024',
          appearances: [{ appearance: 'luminosity', value: 'dark' }],
        },
      ],
      info: { author: 'icon-studio', version: 1 },
    };
    yield* verifyAssetCatalog(contents.images, files);
    return {
      files: [
        ...bundle.files,
        ...files,
        createTextFile(`${AppIconSetDir}/Contents.json`, 'ios', 'json', `${JSON.stringify(contents, null, 2)}\n`),
      ],
      warnings: [
        ...bundle.warnings,
        'iOS Dark: use the layered .icon for the authored background. The raster catalog uses the system Dark background.',
      ],
    };
  }
  const master = yield* ctx.render({ target: 'ios', size: MasterSize, enclosure: 'square' });

  const slots = yield* Effect.forEach(IosIconSlots, (slot) =>
    Effect.gen(function* () {
      const pixels = Math.round(slot.size * slot.scale);
      const filename = slot.scale === 1 ? `icon-${slot.size}.png` : `icon-${slot.size}@${slot.scale}x.png`;
      const png = yield* ctx.images.downsamplePng(master, pixels, { alpha: 'opaque' });
      return {
        file: createPngFile(`${AppIconSetDir}/${filename}`, 'ios', png, pixels, 'opaque'),
        image: {
          filename,
          idiom: 'universal',
          platform: 'ios',
          ...(slot.size !== 1024 && { scale: `${slot.scale}x` }),
          size: `${slot.size}x${slot.size}`,
        },
      };
    }),
  );
  const contents = { images: slots.map((slot) => slot.image), info: { author: 'icon-studio', version: 1 } };
  const files = [
    ...slots.map((slot) => slot.file),
    createTextFile(`${AppIconSetDir}/Contents.json`, 'ios', 'json', `${JSON.stringify(contents, null, 2)}\n`),
  ];
  yield* verifyAssetCatalog(contents.images, files);
  return { files: [...bundle.files, ...files], warnings: bundle.warnings };
});

interface CatalogImage {
  readonly filename: string;
  readonly size: string;
  readonly scale?: string;
  readonly appearances?: ReadonlyArray<{ readonly appearance: string; readonly value: string }>;
}

function fail(message: string) {
  return Effect.fail(new PackageError({ target: 'ios', message }));
}

/** Checks that every `Contents.json` image maps to an emitted opaque PNG with the slot's pixel size. */
const verifyAssetCatalog = Effect.fn('verifyAssetCatalog')(function* (
  images: ReadonlyArray<CatalogImage>,
  files: ReadonlyArray<PackagedFile>,
) {
  const byPath = new Map(files.map((file) => [file.path, file]));
  for (const image of images) {
    const file = byPath.get(`${AppIconSetDir}/${image.filename}`);
    if (!file) {
      return yield* fail(`Contents.json references ${image.filename}, which was not emitted`);
    }
    const expected = Math.round(Number.parseFloat(image.size) * Number.parseFloat(image.scale ?? '1'));
    if (file.width !== expected || file.height !== expected) {
      return yield* fail(`${image.filename} is ${file.width ?? 0}px, expected ${expected}px`);
    }
    const isDark = image.appearances?.some(({ appearance, value }) => appearance === 'luminosity' && value === 'dark');
    const alpha = isDark ? 'preserve' : 'opaque';
    if (file.alpha !== alpha) {
      return yield* fail(`${image.filename} uses the wrong transparency policy (expected ${alpha})`);
    }
  }
});
