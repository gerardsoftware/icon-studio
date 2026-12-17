import { parseRecipeJson, resolveRecipeFromMemory } from '@icon-studio/core/browser';
import { Effect, Result } from 'effect';

import { describeError } from '#engine/protocol';
import { importAppleDocument, isAppleDocument } from '#studio/apple-import';
import { readUpload } from '#studio/files';
import { getFileExtension, isImagePath, normalizeRelativePath } from '#studio/state';
import type { ImportedFile, StudioAction } from '#studio/state';

/** Turns dropped or picked files into one import action: an `icon.json` with its images, or images as new layers. */
export async function createImportAction(uploads: ReadonlyArray<File>, apple = false): Promise<StudioAction> {
  const files = await Promise.all(uploads.map((upload) => readUpload(upload)));
  return buildImportAction(files, apple);
}

/** Pure import planner for already-read files: resolves image paths relative to the imported recipe folder. */
export async function buildImportAction(files: ReadonlyArray<ImportedFile>, apple = false): Promise<StudioAction> {
  const [first] = files;
  if (first && files.length === 1 && /\.(?:zip|icon)$/i.test(first.path) && typeof first.content !== 'string') {
    return buildImportAction(await readIconArchive(first.content), apple || /\.icon$/i.test(first.path));
  }
  const recipeFile = selectRecipeFile(files);
  const images = files.filter((file) => isImagePath(file.path));
  if (!recipeFile) {
    if (apple) {
      throw new Error('Choose a .icon folder or ZIP containing icon.json and Assets.');
    }
    if (images.length === 0) {
      throw new Error('Drop an icon.json, or SVG, PNG or JPEG images to add as layers');
    }
    return { type: 'import', recipe: null, files: images };
  }
  const recipePath = normalizeRelativePath(recipeFile.path);
  const slash = recipePath.lastIndexOf('/');
  const baseDir = slash === -1 ? '' : recipePath.slice(0, slash);
  const relativeImages = images.map((image) => ({
    ...image,
    path: relativeToDir(baseDir, normalizeRelativePath(image.path)),
  }));
  const bytes =
    typeof recipeFile.content === 'string' ? new TextEncoder().encode(recipeFile.content) : recipeFile.content;
  const parsed = await Effect.runPromise(Effect.result(parseRecipeJson(bytes, recipePath)));
  if (Result.isFailure(parsed)) {
    throw new Error(describeError(parsed.failure).message);
  }
  const raw = parsed.success;
  if (apple && !isAppleDocument(raw)) {
    throw new Error('Choose the .icon folder that contains the Apple icon.json and Assets.');
  }
  const project = isAppleDocument(raw) ? JSON.stringify(importAppleDocument(raw, baseDir, relativeImages)) : bytes;
  // Resolve against this project's files before replacing the canvas. An unrelated open project can
  // contain identically named artwork, so never fall back to the previous project's assets.
  const contents = new Map(relativeImages.map((image) => [image.path, image.content]));
  for (const file of files) {
    if (file !== recipeFile && /\.(?:json|webmanifest)$/i.test(file.path)) {
      contents.set(relativeToDir(baseDir, normalizeRelativePath(file.path)), file.content);
    }
  }
  const resolved = await Effect.runPromise(Effect.result(resolveRecipeFromMemory(project, contents)));
  if (Result.isFailure(resolved)) {
    const message = describeError(resolved.failure).message;
    throw new Error(
      resolved.failure._tag === 'IoError'
        ? message + ' Choose Import Folder to include the project’s images.'
        : message,
    );
  }
  const { config, format, pwaManifest } = resolved.success;
  // Keep saved Studio projects portable after the source folder is closed.
  const imported = pwaManifest
    ? { ...config, targets: { ...config.targets, pwa: { ...config.targets?.pwa, manifest: pwaManifest } } }
    : config;
  return {
    type: 'import',
    recipe: { config: imported, format },
    files: relativeImages,
  };
}

async function readIconArchive(bytes: Uint8Array): Promise<ReadonlyArray<ImportedFile>> {
  const { unzipSync } = await import('fflate');
  const names = new Set<string>();
  let remaining = 64 * 1024 * 1024;
  try {
    const entries = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (name.startsWith('__MACOSX/') || !/(?:^|\/)(?:icon\.json|Assets\/[^/]+\.(?:svg|png|jpe?g))$/i.test(name)) {
          return false;
        }
        remaining -= originalSize;
        if (remaining < 0 || names.size >= 256 || name !== normalizeRelativePath(name) || names.has(name)) {
          throw new Error('Invalid icon archive');
        }
        names.add(name);
        return true;
      },
    });
    const files = Object.entries(entries);
    if (files.filter(([path]) => path.split('/').at(-1) === 'icon.json').length !== 1) {
      throw new Error('Expected one icon document');
    }
    return files.map(([path, content]) => ({
      path,
      content: /\.(json|svg)$/i.test(path) ? new TextDecoder().decode(content) : content,
    }));
  } catch {
    throw new Error('Choose a valid ZIP containing one icon.json and its assets (up to 64 MB uncompressed).');
  }
}

function selectRecipeFile(files: ReadonlyArray<ImportedFile>): ImportedFile | undefined {
  const jsonFiles = files.filter((file) => getFileExtension(file.path) === 'json');
  const iconJsons = jsonFiles
    .filter((file) => {
      const normalized = normalizeRelativePath(file.path);
      return normalized === 'icon.json' || normalized.endsWith('/icon.json');
    })
    .toSorted(
      (a, b) => normalizeRelativePath(a.path).split('/').length - normalizeRelativePath(b.path).split('/').length,
    );
  return iconJsons[0] ?? jsonFiles[0];
}

function relativeToDir(baseDir: string, filePath: string): string {
  if (baseDir === '') {
    return filePath;
  }
  const base = baseDir.split('/');
  const target = filePath.split('/');
  let shared = 0;
  while (shared < base.length && base[shared] === target[shared]) {
    shared++;
  }
  return [...base.slice(shared).map(() => '..'), ...target.slice(shared)].join('/');
}
