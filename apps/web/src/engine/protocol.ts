// Messages between the studio and its render worker. Requests and responses share an id.

import type { BuildManifest, EnclosurePolicy, TargetName, ValidationIssue } from '@icon-studio/core/browser';

import type { FileContent } from '#studio/state';

/** Reference to a synced file set: reuse by ID, patch a synced base, or replace with a full snapshot. */
export type SyncedFiles =
  | { readonly mode: 'reuse'; readonly id: number }
  | { readonly mode: 'replace'; readonly id: number; readonly files: ReadonlyMap<string, FileContent> }
  | {
      readonly mode: 'patch';
      readonly id: number;
      readonly baseId: number;
      readonly set: ReadonlyArray<readonly [string, FileContent]>;
      readonly remove: ReadonlyArray<string>;
    };

/** Reference to serialized recipe JSON synced with the worker: reuse by ID or store new text. */
export type SyncedRecipe =
  | { readonly mode: 'reuse'; readonly id: number }
  | { readonly mode: 'set'; readonly id: number; readonly text: string };

/** A recipe and its companion files as sent to the render worker. */
export interface RecipeInput {
  readonly recipe: SyncedRecipe;
  readonly files: SyncedFiles;
  /** File-set IDs evicted from the main thread's sync table, dropped by the worker in lockstep. */
  readonly dropFiles?: ReadonlyArray<number>;
  /** Recipe IDs evicted from the main thread's sync table, dropped by the worker in lockstep. */
  readonly dropRecipes?: ReadonlyArray<number>;
}

/** One-way control signal. Ending a drag may not require another preview. */
export const DiscardDraft = 'discard-draft';
export const MinPreviewSize = 256;

export interface PreviewRequest {
  /** Temporary lower-resolution transform frame. */
  readonly draft?: boolean;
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

/** A standalone paint request has no recipe, so it never changes the synchronized document. */
export interface ArtworkRequest {
  readonly kind: 'artwork';
  readonly id: number;
  readonly svg: string;
  readonly size: number;
}

export const MaxArtworkSize = 4096;

export function isArtworkRequest(message: unknown): message is ArtworkRequest {
  return (
    hasKind(message, ArtworkKinds) &&
    typeof message === 'object' &&
    message !== null &&
    'svg' in message &&
    typeof message.svg === 'string' &&
    'size' in message &&
    typeof message.size === 'number' &&
    Number.isInteger(message.size) &&
    message.size > 0 &&
    message.size <= MaxArtworkSize
  );
}
const ArtworkKinds = new Set(['artwork']);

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
