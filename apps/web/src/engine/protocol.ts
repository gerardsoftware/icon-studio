// Messages between the studio and its render worker. They share the worker's port with the rasterizer bridge,
// whose messages use their own `type` field, so every studio message carries a `kind` instead.

import type { BuildManifest, EnclosurePolicy, TargetName, ValidationIssue } from '@icon-studio/core/browser';

import type { FileContent } from '#studio/state';

/** A recipe as JSON text, with the files its paths name. */
export interface RecipeInput {
  readonly recipe: string;
  readonly files: ReadonlyMap<string, FileContent>;
}

export interface PreviewRequest {
  readonly size: number;
  readonly enclosure: EnclosurePolicy;
  /** Crops the render to a circle, as Android round launchers do. */
  readonly circleMask: boolean;
}

export interface PreviewResult {
  readonly rgba: Uint8ClampedArray<ArrayBuffer>;
  readonly size: number;
  readonly durationMs: number;
  readonly cached: boolean;
  readonly warnings: ReadonlyArray<string>;
}

export interface PlatformImage {
  readonly path: string;
  readonly size: number;
  readonly image: Blob;
  readonly detail?: string;
}

export type PreviewTarget = TargetName | 'custom';

export interface PlatformTile {
  readonly group: PreviewTarget;
  readonly id: string;
  readonly label: string;
  readonly images: ReadonlyArray<PlatformImage>;
  readonly note?: string;
  readonly simulation?: boolean;
}

export interface PlatformGridResult {
  readonly tiles: ReadonlyArray<PlatformTile>;
  readonly durationMs: number;
}

export interface ExportedFile {
  readonly path: string;
  readonly bytes: number;
}

export interface ExportResult {
  readonly manifest: BuildManifest;
  readonly zip: Uint8Array;
  readonly files: ReadonlyArray<ExportedFile>;
  readonly warnings: ReadonlyArray<string>;
  readonly durationMs: number;
}

export type EngineRequest =
  | { readonly kind: 'preview'; readonly id: number; readonly input: RecipeInput; readonly request: PreviewRequest }
  | { readonly kind: 'platforms'; readonly id: number; readonly input: RecipeInput; readonly target: PreviewTarget }
  | {
      readonly kind: 'export';
      readonly id: number;
      readonly input: RecipeInput;
      readonly targets: ReadonlyArray<TargetName>;
    };

export type EngineResponse =
  | { readonly kind: 'preview'; readonly id: number; readonly value: PreviewResult }
  | { readonly kind: 'platforms'; readonly id: number; readonly value: PlatformGridResult }
  | { readonly kind: 'export'; readonly id: number; readonly value: ExportResult }
  | {
      readonly kind: 'error';
      readonly id: number;
      readonly message: string;
      readonly issues: ReadonlyArray<ValidationIssue>;
    };

const RequestKinds = new Set(['preview', 'platforms', 'export']);
const ResponseKinds = new Set(['preview', 'platforms', 'export', 'error']);

export function isEngineRequest(message: unknown): message is EngineRequest {
  return hasKind(message, RequestKinds);
}

export function isEngineResponse(message: unknown): message is EngineResponse {
  return hasKind(message, ResponseKinds);
}

function hasKind(message: unknown, kinds: ReadonlySet<string>) {
  return (
    typeof message === 'object' &&
    message !== null &&
    'kind' in message &&
    typeof message.kind === 'string' &&
    kinds.has(message.kind) &&
    'id' in message &&
    typeof message.id === 'number'
  );
}

export interface ErrorDescription {
  readonly message: string;
  readonly issues: ReadonlyArray<ValidationIssue>;
}

/** The message and issues of an Effect failure or thrown value. */
export function describeError(error: unknown): ErrorDescription {
  if (typeof error !== 'object' || error === null) {
    return { message: String(error), issues: [] };
  }
  const message = 'message' in error && typeof error.message === 'string' ? error.message : String(error);
  const issues = 'issues' in error && Array.isArray(error.issues) ? error.issues.filter(isValidationIssue) : [];
  return { message, issues };
}

function isValidationIssue(value: unknown): value is ValidationIssue {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    'message' in value &&
    typeof value.message === 'string'
  );
}
