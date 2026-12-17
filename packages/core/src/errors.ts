import { Data } from 'effect';

/** One actionable problem found while validating a recipe or asset. */
export interface ValidationIssue {
  /** Dotted location of the problem, such as `recipe.layers.0.opacity` or an asset path. */
  readonly path: string;
  readonly message: string;
  readonly code?: string;
}

/** The recipe document is malformed, inconsistent, or references unknown layers. */
export class RecipeError extends Data.TaggedError('RecipeError')<{
  readonly message: string;
  readonly issues: ReadonlyArray<ValidationIssue>;
  readonly filePath?: string;
}> {}

/** A referenced asset is unsafe, unportable, or unreadable as an icon layer. */
export class AssetError extends Data.TaggedError('AssetError')<{
  readonly message: string;
  readonly assetPath: string;
  readonly issues: ReadonlyArray<ValidationIssue>;
}> {}

export type RenderErrorCode = 'renderer_error' | 'invalid_recipe';

/** The Liquid Glass renderer could not produce an image or a `.icon` bundle. */
export class RenderError extends Data.TaggedError('RenderError')<{
  readonly code: RenderErrorCode;
  readonly message: string;
  readonly details?: string;
  readonly issues?: ReadonlyArray<ValidationIssue>;
}> {}

/** A platform package (favicon set, Android resources, `.icon`, …) could not be produced. */
export class PackageError extends Data.TaggedError('PackageError')<{
  readonly target: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** A required external dependency is missing or unusable. */
export class EnvironmentError extends Data.TaggedError('EnvironmentError')<{
  readonly dependency: string;
  readonly message: string;
  readonly hint?: string;
}> {}

/** A file system operation failed. */
export class IoError extends Data.TaggedError('IoError')<{
  readonly path: string;
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type IconStudioError = RecipeError | AssetError | RenderError | PackageError | EnvironmentError | IoError;
