// Packages a resolved recipe for every requested platform, in memory. Shared by `buildDefinition`, which commits the
// files to disk, and `buildIconsInMemory`, which returns them with a ZIP for browsers.

import { Clock, Effect } from 'effect';

import { PackageError, RecipeError } from '#errors';
import type { RenderError } from '#errors';
import { packageAndroid } from '#packaging/android';
import { BuildManifestFileName, CompilerName, CompilerVersion, encodeManifest } from '#packaging/build-manifest';
import type { BuildArtifact, BuildManifest } from '#packaging/build-manifest';
import { createPackagerContext } from '#packaging/context';
import { packageCustom } from '#packaging/custom';
import { verifyPackagedFile } from '#packaging/files';
import { packageIos } from '#packaging/ios';
import { packageMacos } from '#packaging/macos';
import type { PackagedFile, Packager } from '#packaging/types';
import { createWebHead, packageFavicon, packagePwa } from '#packaging/web';
import { packageWindows } from '#packaging/windows';
import { digestSha256 } from '#recipe/encoding';
import type { ResolvedRecipe } from '#recipe/resolve';
import { AllTargets } from '#recipe/schema';
import type { IconOutput, TargetName } from '#recipe/schema';
import { colorVariantError } from '#recipe/variants';
import { isTargetEnabled } from '#recipe/target';
import type { RendererSession } from '#renderer/session';

const Packagers: Readonly<Record<TargetName, Packager>> = {
  web: packageFavicon,
  pwa: packagePwa,
  android: packageAndroid,
  ios: packageIos,
  windows: packageWindows,
  macos: packageMacos,
};

export interface PackagedIcons {
  /** Every output keyed by its path, including the report when requested. */
  readonly files: ReadonlyMap<string, Uint8Array>;
  readonly manifest: BuildManifest;
  readonly warnings: ReadonlyArray<string>;
}

/** Checks the requested targets against the recipe and returns the packaged targets in build order. */
export const selectTargets = Effect.fn('selectTargets')(function* (
  resolved: ResolvedRecipe,
  requested: ReadonlyArray<TargetName> | undefined,
  output: IconOutput = resolved.config.output ?? {},
): Effect.fn.Return<ReadonlyArray<TargetName>, RecipeError> {
  if (requested !== undefined) {
    const unknown = requested.filter((target) => !(AllTargets as ReadonlyArray<string>).includes(target));
    if (unknown.length > 0) {
      return yield* Effect.fail(
        new RecipeError({
          message: `Unknown target ${unknown.join(', ')}; expected one of ${AllTargets.join(', ')}`,
          issues: unknown.map((target) => ({ path: 'targets', message: `Unknown target "${target}"` })),
        }),
      );
    }
  }
  for (const [index, entry] of (output.exports ?? []).entries()) {
    if (entry.variant) {
      const error = colorVariantError(resolved, entry.variant, `output.exports.${index}.variant`);
      if (error) {
        return yield* Effect.fail(error);
      }
    }
  }
  const targets = AllTargets.filter((target) =>
    requested ? requested.includes(target) : isTargetEnabled(resolved.config, target),
  );
  if (!targets.length && !output.exports?.length) {
    return yield* Effect.fail(
      new RecipeError({
        message: 'No targets to build',
        issues: [{ path: 'targets', message: 'Enable a platform or add a file to output.exports' }],
      }),
    );
  }
  return targets;
});

export const DefaultOutputRoot = '.';

export const DefaultDirectories: Readonly<Record<TargetName, string>> = {
  web: 'web',
  pwa: 'web',
  android: 'android/res',
  ios: 'ios',
  windows: 'windows',
  macos: 'macos',
};

export function outputDirectories(overrides: IconOutput['targets']) {
  const dirs = { ...DefaultDirectories };
  for (const name of AllTargets) {
    const value = overrides?.[name];
    if (value) {
      dirs[name] = value
        .split('/')
        .filter((part) => part && part !== '.')
        .join('/');
    }
  }
  return dirs;
}

function prefix(dir: string) {
  return dir ? dir + '/' : '';
}

/** Paths in the generated HTML are relative to the directory served as the site root. */
function webPrefix(web: string, pwa: string) {
  const base = web.split('/').filter(Boolean);
  const path = pwa.split('/').filter(Boolean);
  while (base.length && base[0] === path[0]) {
    base.shift();
    path.shift();
  }
  return (
    (base.length ? '../'.repeat(base.length) : '/') + prefix(path.map((part) => encodeURIComponent(part)).join('/'))
  );
}

/**
 * Renders, packages and validates `targets` with `session`, returning the files and their manifest. Identical
 * renders and the `.icon` export run once however many targets need them.
 */
export const packageIcons = Effect.fn('packageIcons')(function* (
  resolved: ResolvedRecipe,
  session: RendererSession,
  targets: ReadonlyArray<TargetName>,
  recipePath: string,
  output: IconOutput = resolved.config.output ?? {},
): Effect.fn.Return<PackagedIcons, RenderError | PackageError> {
  const ctx = yield* createPackagerContext(resolved, session);
  const results = yield* Effect.forEach(targets, (target) => Packagers[target](ctx));
  const packaged = results.flatMap((result) => result.files);
  const dirs = outputDirectories(output.targets);
  const head = createWebHead(packaged, targets.includes('web') ? webPrefix(dirs.web, dirs.pwa) : '/');
  if (head) {
    packaged.push(head);
  }
  for (const item of output.exports ?? []) {
    const result = yield* packageCustom(ctx, item);
    results.push(result);
    packaged.push(...result.files);
  }
  const files: Array<PackagedFile> = [];
  for (const file of packaged) {
    if (file.target === 'custom') {
      files.push(file);
      continue;
    }
    const base = prefix(DefaultDirectories[file.target]);
    if (!file.path.startsWith(base)) {
      return yield* Effect.fail(
        new PackageError({ target: file.target, message: `Expected ${file.path} under ${base}` }),
      );
    }
    files.push({ ...file, path: prefix(dirs[file.target]) + file.path.slice(base.length) });
  }
  yield* Effect.forEach(files, verifyPackagedFile, { discard: true });

  const contents = new Map<string, Uint8Array>();
  const names = new Set([BuildManifestFileName]);
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (names.has(key)) {
      return yield* Effect.fail(new PackageError({ target: file.target, message: `${file.path} is emitted twice` }));
    }
    names.add(key);
    contents.set(file.path, file.bytes);
  }

  for (const file of files) {
    const parts = file.path.toLowerCase().split('/');
    parts.pop();
    while (parts.length) {
      if (names.has(parts.join('/'))) {
        return yield* Effect.fail(
          new PackageError({ target: file.target, message: file.path + ' conflicts with an output file' }),
        );
      }
      parts.pop();
    }
  }
  const warnings = [
    ...new Set([...resolved.warnings, ...results.flatMap((result) => result.warnings), ...ctx.listWarnings()]),
  ];
  const appleCompatibility = ctx.getAppleIconCompatibility();
  const artifacts = yield* Effect.forEach(files, toArtifact);
  const manifest: BuildManifest = {
    schemaVersion: 1,
    generatedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    compiler: { name: CompilerName, version: CompilerVersion },
    renderer: session.getInfo(),
    recipePath,
    iconName: resolved.recipe.name ?? null,
    inputHashes: { recipe: resolved.hashes.recipe, files: resolved.hashes.files },
    targets,
    variants: ctx.listVariants(),
    artifacts: artifacts.toSorted((a, b) => a.path.localeCompare(b.path)),
    appleIconCompatibility: appleCompatibility ?? null,
    warnings,
    integration: getIntegrationNotes(
      targets,
      appleCompatibility?.xcode,
      dirs,
      !!resolved.config.targets?.pwa?.manifest,
    ),
  };
  if (output.manifest) {
    contents.set(BuildManifestFileName, encodeManifest(manifest));
  }
  return { files: contents, manifest, warnings };
});

function toArtifact(file: PackagedFile): Effect.Effect<BuildArtifact> {
  return Effect.map(
    Effect.promise(() => digestSha256(file.bytes)),
    (sha256) => ({
      path: file.path,
      target: file.target,
      format: file.format,
      width: file.width ?? null,
      height: file.height ?? null,
      alpha: file.alpha ?? null,
      bytes: file.bytes.length,
      sha256,
    }),
  );
}

function getIntegrationNotes(
  targets: ReadonlyArray<TargetName>,
  xcode: 'xcode-26+' | 'xcode-27+' | undefined,
  dirs: Record<TargetName, string>,
  hasPwaManifest: boolean,
): ReadonlyArray<string> {
  const xcodeVersion = xcode === 'xcode-27+' ? 'Xcode 27' : 'Xcode 26';
  const folder = (target: TargetName) => prefix(dirs[target]) || './';
  const notes: Record<TargetName, ReadonlyArray<string>> = {
    web: [
      `web: serve the exported favicon files from the site root and paste the matching tags from ${folder('web')}head.html into <head>.`,
    ],
    pwa: [
      hasPwaManifest
        ? `pwa: serve ${folder('pwa')}manifest.webmanifest alongside its icons and link the manifest from <head>.`
        : `pwa: add the standard and maskable icons from ${folder('pwa')} to your app manifest or set targets.pwa.manifest to true to generate one.`,
    ],
    android: [
      `android: copy ${folder('android')} into app/src/main/res/ and set android:icon="@mipmap/ic_launcher" and android:roundIcon="@mipmap/ic_launcher_round" in AndroidManifest.xml.`,
    ],
    ios: [
      `ios: prefer the native ${folder('ios')}AppIcon.icon bundle (${xcodeVersion} or later), which keeps the Liquid Glass layers; add it to the target and set the App Icon name to "AppIcon".`,
      `ios: For older Xcode versions, add only ${folder('ios')}AppIcon.appiconset. Its Dark entry uses the system background.`,
    ],
    windows: [`windows: use ${folder('windows')}icon.ico as the application or installer icon.`],
    macos: [
      `macos: prefer the native ${folder('macos')}AppIcon.icon bundle (${xcodeVersion} or later); ${folder('macos')}icon.icns is the flattened fallback for older Xcode versions, Electron and Tauri.`,
    ],
  };
  return targets.flatMap((target) => notes[target]);
}
