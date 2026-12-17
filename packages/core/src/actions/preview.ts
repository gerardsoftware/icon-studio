import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { Effect } from 'effect';
import sharp from 'sharp';

import { IoError, PackageError } from '#errors';
import type { AssetError, RecipeError, RenderError } from '#errors';
import { AdaptiveSafeZoneScale } from '#packaging/android';
import { readPngSize } from '#packaging/png';
import { composeContactSheet, downsamplePng } from '#packaging/resample';
import { MaskableForegroundScale } from '#packaging/web';
import { colorVariantError } from '#recipe/variants';
import { deriveRenderVariant } from '#recipe/resolve';
import { loadAndResolveRecipe } from '#recipe/resolver';
import type { VariantRequest } from '#recipe/resolve';
import type { AppearanceMode, EnclosurePolicy, TargetName } from '#recipe/schema';
import type { RenderingOptions } from '#renderer/session';
import { withSession } from './session.ts';

export interface PreviewOptions extends RenderingOptions {
  readonly recipePath: string;
  /** The PNG to write. Its directory is created when missing. */
  readonly outPath: string;
  /** Edge of a single preview in pixels. Defaults to 1024. Ignored for a contact sheet. */
  readonly size?: number;
  readonly variant?: string;
  readonly appearance?: AppearanceMode;
  readonly enclosure?: EnclosurePolicy;
  /** Apply this target's overrides. Without one, the recipe renders as written. */
  readonly target?: TargetName;
  /** Write a contact sheet of real sizes and platform masks instead of one image. */
  readonly contactSheet?: boolean;
}

export interface PreviewResult {
  readonly outPath: string;
  readonly width: number;
  readonly height: number;
  readonly warnings: ReadonlyArray<string>;
}

const DefaultPreviewSize = 1024;
// The contact sheet shows at most 512px, so its masters do not need more.
const ContactSheetMasterSize = 512;

/** Renders one preview PNG, or a contact sheet, and writes it to `outPath` in one step. */
export const previewIcon = Effect.fn('previewIcon')(function* (
  options: PreviewOptions,
): Effect.fn.Return<PreviewResult, RecipeError | AssetError | IoError | RenderError | PackageError> {
  const outPath = path.resolve(options.outPath);
  const resolved = yield* loadAndResolveRecipe(options.recipePath);
  if (options.variant !== undefined) {
    const error = colorVariantError(resolved, options.variant, 'variant');
    if (error) {
      return yield* Effect.fail(error);
    }
  }
  const appearance = { appearance: options.appearance, variant: options.variant };
  const common = { ...appearance, ...(options.target && { target: options.target }) };

  const { png, warnings } = yield* withSession(options, (session) =>
    Effect.gen(function* () {
      const render = (request: VariantRequest) => session.renderVariant(deriveRenderVariant(resolved, request));
      if (!options.contactSheet) {
        const image = yield* render({
          ...common,
          size: options.size ?? DefaultPreviewSize,
          ...(options.enclosure && { enclosure: options.enclosure }),
        });
        return { png: image.png, warnings: image.warnings };
      }
      const size = ContactSheetMasterSize;
      // The size panels honor `--target`; each platform mask tile always uses its own platform's target.
      const squircle = yield* render({ ...common, size, enclosure: 'squircle' });
      const appleSquircle = yield* render({ ...appearance, target: 'ios', size, enclosure: 'squircle' });
      const squareRaw = yield* render({ ...appearance, target: 'ios', size, enclosure: 'square' });
      const maskableRaw = yield* render({
        ...appearance,
        target: 'pwa',
        size,
        enclosure: 'square',
        defaultForegroundScale: MaskableForegroundScale,
        slot: 'maskable',
      });
      const adaptiveBgRaw = yield* render({
        ...appearance,
        target: 'android',
        size,
        enclosure: 'square',
        includeLayers: false,
      });
      const adaptiveForeground = yield* render({
        ...appearance,
        target: 'android',
        size,
        enclosure: 'transparent',
        disableRefractionAndBlur: true,
        defaultForegroundScale: AdaptiveSafeZoneScale,
      });
      // Match each packager's opaque flattening policy (iOS square, PWA maskable, Android background).
      const square = yield* downsamplePng(squareRaw.png, size, { alpha: 'opaque' });
      const maskable = yield* downsamplePng(maskableRaw.png, size, { alpha: 'opaque' });
      const adaptiveBackground = yield* downsamplePng(adaptiveBgRaw.png, size, { alpha: 'opaque' });
      const adaptive = yield* Effect.tryPromise({
        try: () =>
          sharp(adaptiveBackground)
            .composite([{ input: Buffer.from(adaptiveForeground.png) }])
            .png()
            .toBuffer(),
        catch: (cause) =>
          new PackageError({
            target: 'android',
            message: `Cannot compose the Android adaptive preview: ${cause instanceof Error ? cause.message : String(cause)}`,
            cause,
          }),
      });
      const sheet = yield* composeContactSheet({
        ...(resolved.config.recipe.name && { title: resolved.config.recipe.name }),
        squircle: squircle.png,
        appleSquircle: appleSquircle.png,
        square,
        maskable,
        adaptive,
      });
      const allWarnings = [
        ...squircle.warnings,
        ...appleSquircle.warnings,
        ...squareRaw.warnings,
        ...maskableRaw.warnings,
        ...adaptiveBgRaw.warnings,
        ...adaptiveForeground.warnings,
      ];
      return { png: sheet, warnings: [...new Set(allWarnings)] };
    }),
  );

  yield* writeAtomically(outPath, png);
  const { width, height } = readPngSize(png) ?? { width: 0, height: 0 };
  return { outPath, width, height, warnings: [...new Set([...resolved.warnings, ...warnings])] };
});

/** Writes to a sibling temporary file, then renames it over `filePath`. */
function writeAtomically(filePath: string, bytes: Uint8Array) {
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  return Effect.tryPromise({
    try: async () => {
      await mkdir(path.dirname(filePath), { recursive: true });
      try {
        await writeFile(temporary, bytes);
        await rename(temporary, filePath);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
    },
    catch: (cause) =>
      new IoError({
        path: filePath,
        message: `Cannot write the preview: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      }),
  });
}
