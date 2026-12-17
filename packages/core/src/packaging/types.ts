import type { Effect } from 'effect';

import type { PackageError, RenderError } from '#errors';
import type { ImageOps } from '#image-engine';
import type { RenderVariant, ResolvedRecipe, VariantRequest } from '#recipe/resolve';
import type { TargetName } from '#recipe/schema';
import type { AppleIconBundle } from '#renderer/apple-icon';

/** How an emitted PNG treats transparency: `opaque` has no transparent pixel, `preserve` keeps the alpha channel. */
export type AlphaPolicy = 'opaque' | 'preserve';

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export type ArtifactFormat = 'png' | 'svg' | 'ico' | 'icns' | 'json' | 'xml' | 'html' | 'icon';

/** One file a packager emits, with the facts the build validates and records in its manifest. */
export interface PackagedFile {
  /** Output path relative to the build directory, with `/` separators, such as `web/icon-192.png`. */
  readonly path: string;
  readonly target: TargetName | 'custom';
  readonly format: ArtifactFormat;
  readonly bytes: Uint8Array;
  /** Pixel width for raster images; the largest entry for `.ico` and `.icns`. */
  readonly width?: number;
  readonly height?: number;
  readonly alpha?: AlphaPolicy;
}

/** A render the build asked for, as recorded in the build manifest. */
export interface RenderedVariantRecord {
  readonly target: TargetName | undefined;
  readonly size: number;
  readonly mode: RenderVariant['mode'];
  readonly enclosure: RenderVariant['enclosure'];
  readonly variantKey: string;
}

/** What every platform packager receives: the recipe and shared, deduplicating access to the renderer. */
export interface PackagerContext {
  readonly resolved: ResolvedRecipe;
  /** Renders one variant as a PNG. Identical variants render once per build. */
  readonly render: (request: VariantRequest) => Effect.Effect<Uint8Array, RenderError>;
  /** Resampling, SVG rasterization and masking on the session's image engine. */
  readonly images: ImageOps;
  /** Exports the native Apple `.icon` bundle for `target`, reusing an earlier export when the planned inputs match. */
  readonly getAppleIcon: (target?: TargetName) => Effect.Effect<AppleIconBundle, RenderError>;
}

export interface PackagerResult {
  readonly files: ReadonlyArray<PackagedFile>;
  readonly warnings: ReadonlyArray<string>;
}

export type Packager = (ctx: PackagerContext) => Effect.Effect<PackagerResult, PackageError | RenderError>;
