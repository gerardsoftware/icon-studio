import { Effect } from 'effect';

import { PackageError } from '#errors';
import type { RenderError } from '#errors';
import type { ResolvedRecipe } from '#recipe/resolve';
import { deriveMonochromeSvg } from '#recipe/svg';
import { getForegroundScale, resolveTargetOverride } from '#recipe/target';
import { MasterSize, createPngFile, createTextFile } from './files.ts';
import type { PackagedFile, PackagerContext, PackagerResult } from './types.ts';

/** Launcher density buckets with their adaptive layer (108 dp) and legacy icon (48 dp) edges in pixels. */
export const AndroidDensities = [
  { name: 'mdpi', adaptive: 108, legacy: 48 },
  { name: 'hdpi', adaptive: 162, legacy: 72 },
  { name: 'xhdpi', adaptive: 216, legacy: 96 },
  { name: 'xxhdpi', adaptive: 324, legacy: 144 },
  { name: 'xxxhdpi', adaptive: 432, legacy: 192 },
] as const;

/** Adaptive icons keep the foreground inside a 66 dp safe zone of the 108 dp layer. */
export const AdaptiveSafeZoneScale = 66 / 108;

/** Share the exact silhouette and placement between the Studio mask and launcher PNGs. */
export function getAndroidMonochrome(resolved: ResolvedRecipe) {
  const silhouette = deriveMonochromeSvg(resolved, {
    target: 'android',
    defaultForegroundScale: AdaptiveSafeZoneScale,
  });
  // Derived art already contains the planned layout. A standalone asset still needs the same inset.
  const scale =
    silhouette.source === 'asset'
      ? AdaptiveSafeZoneScale * getForegroundScale(resolveTargetOverride(resolved.config, 'android'))
      : 1;
  return { ...silhouette, scale };
}

const ResDir = 'android/res';
const AnyDpiDir = `${ResDir}/mipmap-anydpi-v26`;

/**
 * Emits Android launcher resources: adaptive background, foreground and (when derivable) monochrome layers,
 * legacy square and round icons for every density, and the `mipmap-anydpi-v26` adaptive icon XML.
 */
export const packageAndroid = Effect.fn('packageAndroid')(function* (
  ctx: PackagerContext,
): Effect.fn.Return<PackagerResult, PackageError | RenderError> {
  const background = yield* ctx.render({
    target: 'android',
    size: MasterSize,
    enclosure: 'square',
    includeLayers: false,
  });
  const foreground = yield* ctx.render({
    target: 'android',
    size: MasterSize,
    enclosure: 'transparent',
    disableRefractionAndBlur: true,
    defaultForegroundScale: AdaptiveSafeZoneScale,
  });
  const legacy = yield* ctx.render({
    target: 'android',
    size: MasterSize,
    enclosure: 'square',
  });

  const monochrome = getAndroidMonochrome(ctx.resolved);

  const files = yield* Effect.forEach(AndroidDensities, (density) =>
    Effect.gen(function* () {
      const dir = `${ResDir}/mipmap-${density.name}`;
      const legacyPng = yield* ctx.images.downsamplePng(legacy, density.legacy, { alpha: 'opaque' });
      const roundBase = yield* ctx.images.downsamplePng(legacy, density.legacy, { alpha: 'preserve' });
      const densityFiles: Array<PackagedFile> = [
        createPngFile(
          `${dir}/ic_launcher_background.png`,
          'android',
          yield* ctx.images.downsamplePng(background, density.adaptive, { alpha: 'opaque' }),
          density.adaptive,
          'opaque',
        ),
        createPngFile(
          `${dir}/ic_launcher_foreground.png`,
          'android',
          yield* ctx.images.downsamplePng(foreground, density.adaptive, { alpha: 'preserve' }),
          density.adaptive,
          'preserve',
        ),
        createPngFile(`${dir}/ic_launcher.png`, 'android', legacyPng, density.legacy, 'opaque'),
        createPngFile(
          `${dir}/ic_launcher_round.png`,
          'android',
          yield* ctx.images.applyCircleMask(roundBase, density.legacy),
          density.legacy,
          'preserve',
        ),
      ];
      if (monochrome.svg !== null) {
        densityFiles.push(
          createPngFile(
            `${dir}/ic_launcher_monochrome.png`,
            'android',
            yield* ctx.images.renderSvgToPng(monochrome.svg, density.adaptive, {
              alpha: 'preserve',
              scale: monochrome.scale,
            }),
            density.adaptive,
            'preserve',
          ),
        );
      }
      return densityFiles;
    }),
  );

  const xml = createAdaptiveIconXml(monochrome.svg !== null);
  const allFiles = [
    ...files.flat(),
    createTextFile(`${AnyDpiDir}/ic_launcher.xml`, 'android', 'xml', xml),
    createTextFile(`${AnyDpiDir}/ic_launcher_round.xml`, 'android', 'xml', xml),
  ];
  yield* verifyMipmapReferences(allFiles);
  return { files: allFiles, warnings: monochrome.warnings };
});

function createAdaptiveIconXml(hasMonochrome: boolean) {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">',
    '    <background android:drawable="@mipmap/ic_launcher_background" />',
    '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />',
    ...(hasMonochrome ? ['    <monochrome android:drawable="@mipmap/ic_launcher_monochrome" />'] : []),
    '</adaptive-icon>',
    '',
  ].join('\n');
}

/** Checks that every `@mipmap/…` reference in the emitted XML resolves to a PNG in every density bucket. */
function verifyMipmapReferences(files: ReadonlyArray<PackagedFile>) {
  const paths = new Set(files.map((file) => file.path));
  const missing = files
    .filter((file) => file.format === 'xml')
    .flatMap((file) =>
      [...new TextDecoder().decode(file.bytes).matchAll(/@mipmap\/([a-z0-9_]+)/g)].flatMap((match) =>
        AndroidDensities.flatMap((density) => {
          const expected = `${ResDir}/mipmap-${density.name}/${match[1] ?? ''}.png`;
          return paths.has(expected) ? [] : [`${file.path} → ${expected}`];
        }),
      ),
    );
  if (missing.length === 0) {
    return Effect.void;
  }
  return Effect.fail(
    new PackageError({ target: 'android', message: `Unresolved mipmap references: ${missing.join(', ')}` }),
  );
}
