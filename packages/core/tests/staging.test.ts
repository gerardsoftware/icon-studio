import { watch } from 'node:fs';
import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { commitStagedOutput } from '@icon-studio/core';
import { Effect, Fiber } from 'effect';
import { describe, expect, it } from 'vite-plus/test';

import { getOutputLockDir, tryReclaimAbandonedLock } from '#packaging/manifest';
import { runFailure, writeProject } from './helpers.ts';

const CacheFileName = '.icon-studio-cache.json';

function text(entries: Readonly<Record<string, string>>): ReadonlyMap<string, Uint8Array> {
  return new Map(Object.entries(entries).map(([name, value]) => [name, new TextEncoder().encode(value)]));
}

function commit(outDir: string, entries: Readonly<Record<string, string>>) {
  return commitStagedOutput(outDir, text(entries));
}

async function listFiles(dir: string): Promise<ReadonlyArray<string>> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .toSorted();
}

function waitForPrefixEntry(dir: string, prefix: string) {
  const { promise, resolve } = Promise.withResolvers<void>();
  const watcher = watch(dir, (_event, filename) => {
    if (typeof filename === 'string' && filename.startsWith(prefix)) {
      resolve();
    }
  });
  return { promise, close: () => watcher.close() };
}

describe('commitStagedOutput', () => {
  it('refuses to replace unowned files or follow a linked target directory', async () => {
    const root = await writeProject({});
    const outDir = path.join(root, 'app');
    await mkdir(outDir);
    await writeFile(path.join(outDir, 'favicon.svg'), 'mine');
    expect((await runFailure(commit(outDir, { 'favicon.svg': 'new' }))).message).toContain(
      'outside the previous build',
    );
    expect(await readFile(path.join(outDir, 'favicon.svg'), 'utf8')).toBe('mine');
    await symlink(root, path.join(outDir, 'icons'), 'junction');
    expect((await runFailure(commit(outDir, { 'icons/file.png': 'new' }))).message).toContain('symbolic link');
    expect(await readdir(root)).toEqual(['app']);
  });

  it('replaces owned files, removes stale ones and keeps unrelated files', async () => {
    const root = await writeProject({});
    const outDir = path.join(root, 'out');
    await Effect.runPromise(commit(outDir, { 'web/a.png': 'a1', 'android/b.png': 'b1' }));
    await writeFile(path.join(outDir, 'README.md'), 'mine');
    await writeFile(path.join(outDir, 'web', 'custom.txt'), 'mine');

    const written = await Effect.runPromise(commit(outDir, { 'web/a.png': 'a2' }));

    expect(written).toContain('web/a.png');
    expect(await listFiles(outDir)).toEqual([CacheFileName, 'README.md', 'web/a.png', 'web/custom.txt']);
    expect(await readFile(path.join(outDir, 'web', 'a.png'), 'utf8')).toBe('a2');
    const cache: unknown = JSON.parse(await readFile(path.join(outDir, CacheFileName), 'utf8'));
    expect(cache).toMatchObject({ files: ['web/a.png'] });
    expect((await readdir(root)).filter((name) => name.startsWith('.icon-studio-staging-'))).toEqual([]);
  });

  it('keeps unrelated reports and refuses to publish over an unreadable ownership cache', async () => {
    const root = await writeProject({ 'build-manifest.json': 'mine' });
    const files = await Effect.runPromise(commit(root, { 'a.png': 'first' }));
    expect(files).toEqual(['a.png']);
    expect(await readFile(path.join(root, 'build-manifest.json'), 'utf8')).toBe('mine');
    await writeFile(path.join(root, CacheFileName), 'broken');
    expect((await runFailure(commit(root, { 'a.png': 'second' }))).message).toContain('invalid output cache');
    expect(await readFile(path.join(root, 'a.png'), 'utf8')).toBe('first');
  });

  it('leaves the previous output untouched when a write fails part way', async () => {
    const root = await writeProject({});
    const outDir = path.join(root, 'out');
    await Effect.runPromise(commit(outDir, { 'a.png': 'a1', 'old.png': 'old' }));
    const before = await listFiles(outDir);
    const cacheBefore = await readFile(path.join(outDir, CacheFileName), 'utf8');
    // A user directory where the build wants a file. It sorts last, so earlier files are already replaced.
    await mkdir(path.join(outDir, 'z.png'));

    const error = await runFailure(commit(outDir, { 'a.png': 'a2', 'z.png': 'z' }));

    expect(error._tag).toBe('IoError');
    expect(await listFiles(outDir)).toEqual(before);
    expect(await readFile(path.join(outDir, 'a.png'), 'utf8')).toBe('a1');
    expect(await readFile(path.join(outDir, 'old.png'), 'utf8')).toBe('old');
    expect(await readFile(path.join(outDir, CacheFileName), 'utf8')).toBe(cacheBefore);
    expect((await readdir(root)).filter((name) => name.startsWith('.icon-studio-staging-'))).toEqual([]);
  });

  it('refuses paths outside the output directory', async () => {
    const root = await writeProject({});
    const error = await runFailure(commit(path.join(root, 'out'), { '../escape.png': 'x' }));
    expect(error.message).toMatch(/outside/);
    expect(await readdir(root)).toEqual([]);
  });

  it('serializes concurrent commits so a failing sibling cannot overwrite a successful cache', async () => {
    const root = await writeProject({});
    const outDir = path.join(root, 'out');
    await Effect.runPromise(commit(outDir, { 'a.png': 'v1' }));
    await mkdir(path.join(outDir, 'conflict.png'));

    const [good, bad] = await Promise.allSettled([
      Effect.runPromise(commit(outDir, { 'a.png': 'v2', 'b.png': 'b2' })),
      Effect.runPromise(commit(outDir, { 'a.png': 'bad', 'conflict.png': 'x' })),
    ]);

    expect(good.status).toBe('fulfilled');
    expect(bad.status).toBe('rejected');
    expect(await readFile(path.join(outDir, 'a.png'), 'utf8')).toBe('v2');
    expect(await readFile(path.join(outDir, 'b.png'), 'utf8')).toBe('b2');
    const cache: unknown = JSON.parse(await readFile(path.join(outDir, CacheFileName), 'utf8'));
    expect(cache).toMatchObject({ files: ['a.png', 'b.png'] });
    expect((await readdir(root)).filter((name) => name.startsWith('.icon-studio-lock-'))).toEqual([]);
  });

  it('reclaims a stale lock directory left by a dead process', async () => {
    const root = await writeProject({});
    const outDir = path.join(root, 'out');
    const lockDir = getOutputLockDir(outDir);
    await mkdir(lockDir);
    await writeFile(path.join(lockDir, 'owner-dead.json'), JSON.stringify({ pid: 999_999, host: os.hostname() }));

    const written = await Effect.runPromise(commit(outDir, { 'a.png': 'reclaimed' }));
    expect(written).toContain('a.png');
    expect(await readFile(path.join(outDir, 'a.png'), 'utf8')).toBe('reclaimed');
  });

  it('does not reclaim a lock held by a live process', async () => {
    const root = await writeProject({});
    const lockDir = getOutputLockDir(path.join(root, 'out'));
    await mkdir(lockDir);
    await writeFile(path.join(lockDir, 'owner-live.json'), JSON.stringify({ pid: process.pid, host: os.hostname() }));

    expect(await tryReclaimAbandonedLock(lockDir)).toBe(false);
    expect(await readdir(lockDir)).toEqual(['owner-live.json']);
  });

  it('aborts a cancelled commit waiting on a lock without publishing or leaking staging', async () => {
    const root = await writeProject({});
    const outDir = path.join(root, 'out');
    const payload = new Uint8Array(64 * 1024);
    const largeBatch = new Map(Array.from({ length: 150 }, (_, index) => [`batch/${index}.png`, payload] as const));

    const staging = waitForPrefixEntry(root, '.icon-studio-staging-');
    try {
      const active = Effect.runFork(commitStagedOutput(outDir, largeBatch));
      await staging.promise;
      const waiting = Effect.runFork(commit(outDir, { 'cancelled.png': 'nope' }));
      await Effect.runPromise(Fiber.interrupt(waiting));
      await Effect.runPromise(Fiber.join(active));
    } finally {
      staging.close();
    }

    const files = await listFiles(outDir);
    expect(files).not.toContain('cancelled.png');
    expect(files).toContain('batch/0.png');
    expect((await readdir(root)).filter((name) => name.startsWith('.icon-studio-'))).toEqual([]);
  });

  it('settles cleanly when interrupted during staging without leaking staging or publishing later', async () => {
    const root = await writeProject({});
    const outDir = path.join(root, 'out');
    const payload = new Uint8Array(64 * 1024);
    const manyFiles = new Map(Array.from({ length: 200 }, (_, index) => [`dir/${index}.png`, payload] as const));

    const staging = waitForPrefixEntry(root, '.icon-studio-staging-');
    try {
      const fiber = Effect.runFork(commitStagedOutput(outDir, manyFiles));
      await staging.promise;
      await Effect.runPromise(Fiber.interrupt(fiber));
    } finally {
      staging.close();
    }

    // Interruption must wait for staging and lock cleanup, leaving no output or temp directories.
    expect(await readdir(root)).toEqual([]);
    // A subsequent commit succeeds cleanly with only its own files.
    await Effect.runPromise(commit(outDir, { 'clean.png': 'ok' }));
    expect(await listFiles(outDir)).toEqual([CacheFileName, 'clean.png']);
  });
});
