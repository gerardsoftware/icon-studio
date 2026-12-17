import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Effect } from 'effect';
import { afterEach } from 'vite-plus/test';

const TempDirs: Array<string> = [];

afterEach(async () => {
  await Promise.all(TempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Writes `files` into a fresh temporary directory and returns its path. */
export async function writeProject(files: Readonly<Record<string, string | Uint8Array>>) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'icon-studio-'));
  TempDirs.push(dir);
  await Promise.all(Object.entries(files).map(([name, content]) => writeFile(path.join(dir, name), content)));
  return dir;
}

/** Runs an effect that must fail and returns its error. */
export function runFailure<A, E>(effect: Effect.Effect<A, E>): Promise<E> {
  return Effect.runPromise(Effect.flip(effect));
}

/** A 1024 × 1024 circle with a gradient, so composition tests can check ID namespacing. */
export const GlyphSvg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs><linearGradient id="shade"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dddddd"/></linearGradient></defs>
  <circle cx="512" cy="512" r="300" fill="url(#shade)"/>
</svg>`;

/** A ring that also defines `shade`, to collide with {@link GlyphSvg}. */
export const RingSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs><radialGradient id="shade"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#880000"/></radialGradient></defs>
  <circle cx="512" cy="512" r="420" fill="none" stroke="url(#shade)" stroke-width="60"/>
</svg>`;

/** A 1 × 1 red PNG. */
export const TinyPng = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
    'base64',
  ),
);
