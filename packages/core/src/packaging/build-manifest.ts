// The build manifest: what a build emitted, with hashes and integration notes. Pure, so in-memory builds in
// browsers produce the same manifest as builds that commit to disk.

import corePackage from '../../package.json' with { type: 'json' };
import type { TargetName } from '#recipe/schema';
import type { XcodeCompatibility } from '#renderer/apple-icon';
import type { RendererInfo } from '#renderer/renderer';
import type { AlphaPolicy, ArtifactFormat, PackagedFile, RenderedVariantRecord } from './types.ts';

/** Optional JSON report for a build. */
export const BuildManifestFileName = 'build-manifest.json';

/** The compiler recorded in every manifest. */
export const CompilerName = '@icon-studio/core';
export const CompilerVersion = corePackage.version;

export interface BuildArtifact {
  /** Path relative to outDir, with forward slashes. */
  readonly path: string;
  readonly target: PackagedFile['target'];
  readonly format: ArtifactFormat;
  readonly width: number | null;
  readonly height: number | null;
  readonly alpha: AlphaPolicy | null;
  readonly bytes: number;
  readonly sha256: string;
}

/** A record of one build: inputs, renderer, every artifact with its hash, and integration guidance. */
export interface BuildManifest {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly compiler: { readonly name: string; readonly version: string };
  readonly renderer: RendererInfo;
  /** The recipe, relative to the build directory. */
  readonly recipePath: string;
  readonly iconName: string | null;
  readonly inputHashes: { readonly recipe: string; readonly files: Readonly<Record<string, string>> };
  readonly targets: ReadonlyArray<TargetName>;
  readonly variants: ReadonlyArray<RenderedVariantRecord>;
  readonly artifacts: ReadonlyArray<BuildArtifact>;
  readonly appleIconCompatibility: {
    readonly xcode: XcodeCompatibility;
    readonly features: ReadonlyArray<string>;
  } | null;
  readonly warnings: ReadonlyArray<string>;
  readonly integration: ReadonlyArray<string>;
}

/** Encodes the optional report for disk or ZIP output. */
export function encodeManifest(manifest: BuildManifest): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
}
