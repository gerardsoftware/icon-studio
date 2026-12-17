// Browser file boundaries: reading uploads and handing downloads to the user.

import type { ImportedFile } from '#studio/state';
import { getFileExtension, normalizeRelativePath } from '#studio/state';

export const ImageAccept = '.svg,.png,.jpg,.jpeg,image/svg+xml,image/png,image/jpeg';

const TextExtensions = new Set(['svg', 'json']);

/** Reads an upload as text when it is SVG or JSON, and as bytes otherwise, preserving relative folders. */
export async function readUpload(file: File, relativePath?: string): Promise<ImportedFile> {
  const rawPath = relativePath ?? (file.webkitRelativePath === '' ? file.name : file.webkitRelativePath);
  const path = normalizeRelativePath(rawPath);
  if (TextExtensions.has(getFileExtension(path))) {
    return { path, content: await file.text() };
  }
  return { path, content: new Uint8Array(await file.arrayBuffer()) };
}

/** Reads dropped files and recursively traverses any dropped folders, preserving relative paths. */
export async function readDroppedFiles(dataTransfer: DataTransfer): Promise<ReadonlyArray<ImportedFile>> {
  const entries = [...dataTransfer.items].flatMap((item) => {
    const entry = item.webkitGetAsEntry?.();
    return entry ? [entry] : [];
  });
  if (entries.length === 0) {
    return Promise.all([...dataTransfer.files].map((file) => readUpload(file)));
  }
  const nested = await Promise.all(entries.map((entry) => readEntry(entry, '')));
  return nested.flat();
}

export function downloadFile(name: string, content: Uint8Array | string, type: string) {
  const blob = new Blob([typeof content === 'string' ? content : content.slice()], { type });
  downloadBlob(name, blob);
}

export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** A portable ID or filename, such as `glass-layers`. */
export function getSlug(name: string | undefined, fallback = 'icon'): string {
  const slug = (name ?? '')
    .normalize('NFKD')
    .replaceAll(/\p{Mark}/gu, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  return slug || fallback;
}

/** Opens the system file picker and resolves with the chosen files, or none when the user cancels. */
export function pickFiles(accept: string, multiple: boolean): Promise<ReadonlyArray<File>> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.addEventListener('change', () => resolve([...(input.files ?? [])]));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

/** Opens a directory picker so a recipe folder and its nested assets keep their relative paths. */
export function pickDirectory(): Promise<ReadonlyArray<File>> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.webkitdirectory = true;
    input.addEventListener('change', () => resolve([...(input.files ?? [])]));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}

function isFileEntry(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return entry.isDirectory;
}

async function readEntry(entry: FileSystemEntry, prefix: string): Promise<ReadonlyArray<ImportedFile>> {
  const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
  if (isFileEntry(entry)) {
    const file = await new Promise<File>((resolve, reject) => {
      entry.file(resolve, reject);
    });
    return [await readUpload(file, relativePath)];
  }
  if (!isDirectoryEntry(entry)) {
    return [];
  }
  const reader = entry.createReader();
  const children: Array<FileSystemEntry> = [];
  for (;;) {
    const batch = await new Promise<ReadonlyArray<FileSystemEntry>>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (batch.length === 0) {
      break;
    }
    children.push(...batch);
  }
  const nested = await Promise.all(children.map((child) => readEntry(child, relativePath)));
  return nested.flat();
}

export function formatBytes(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}
