import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { Effect, Option, Schema } from 'effect';

import { IoError } from '#errors';
import { CompilerName } from './build-manifest.ts';

const CacheFileName = '.icon-studio-cache.json';
const OwnershipSchema = Schema.fromJsonString(
  Schema.Struct({
    compiler: Schema.Literal(CompilerName),
    version: Schema.Literal(1),
    files: Schema.Array(Schema.String),
  }),
);

// A lock directory holds one `owner-<token>.json` naming the process that holds it.
const LockOwnerSchema = Schema.fromJsonString(Schema.Struct({ pid: Schema.Number, host: Schema.String }));

interface OutputLease {
  readonly staging: string;
  readonly lockDir: string;
  readonly ownerFile: string;
}

/**
 * Writes `files` and the ownership cache into `outDir` as one step. Lock acquisition and staging are interruptible
 * and leave `outDir` untouched if cancelled. Once publication starts, it runs uninterruptibly until every
 * file and cache is committed (or rolled back on failure) and staging and the lock are cleaned up.
 */
export const commitStagedOutput = Effect.fn('commitStagedOutput')(function* (
  outDir: string,
  files: ReadonlyMap<string, Uint8Array>,
): Effect.fn.Return<ReadonlyArray<string>, IoError> {
  const root = path.resolve(outDir);
  const artifactEntries = [...files].toSorted(([a], [b]) => a.localeCompare(b));
  const cache = { compiler: CompilerName, version: 1, files: artifactEntries.map(([name]) => name) };
  const cacheEntry = [CacheFileName, new TextEncoder().encode(JSON.stringify(cache, null, 2) + '\n')] as const;
  const names = new Set<string>();
  for (const [name] of [...artifactEntries, cacheEntry]) {
    if (!isInside(root, name)) {
      return yield* Effect.fail(new IoError({ path: name, message: `Refusing to write "${name}" outside ${root}` }));
    }
    if (names.has(name.toLowerCase())) {
      return yield* Effect.fail(new IoError({ path: name, message: `"${name}" is emitted twice` }));
    }
    names.add(name.toLowerCase());
  }

  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const lease = yield* restore(acquireLockAndStage(root, artifactEntries, cacheEntry));
      return yield* Effect.tryPromise({
        try: () => publishStagedFiles(root, lease.staging, artifactEntries, cacheEntry),
        catch: (cause) => toIoError(root, cause),
      }).pipe(Effect.ensuring(Effect.promise(() => releaseLease(lease))));
    }),
  );
});

const LockRetryDelayMs = 25;
const LockTimeoutMs = 30_000;

/** Returns the sibling lock directory path used to serialize writes to `outDir`. */
export function getOutputLockDir(outDir: string): string {
  const root = path.resolve(outDir);
  const lockHash = createHash('sha256').update(root).digest('hex').slice(0, 12);
  return path.join(path.dirname(root), `.icon-studio-lock-${lockHash}`);
}

/** Acquires the output lock and stages all files; on interrupt, waits for cleanup before returning control. */
function acquireLockAndStage(
  root: string,
  artifactEntries: ReadonlyArray<readonly [string, Uint8Array]>,
  cacheEntry: readonly [string, Uint8Array],
): Effect.Effect<OutputLease, IoError> {
  return Effect.callback<OutputLease, IoError>((resume) => {
    const controller = new AbortController();
    const settled = runAcquireAndStage(root, artifactEntries, cacheEntry, controller.signal).then(
      async (lease) => {
        if (controller.signal.aborted) {
          await releaseLease(lease);
          return;
        }
        resume(Effect.succeed(lease));
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          resume(Effect.fail(toIoError(root, error)));
        }
      },
    );
    return Effect.promise(async () => {
      controller.abort();
      await settled;
    });
  });
}

async function runAcquireAndStage(
  root: string,
  artifactEntries: ReadonlyArray<readonly [string, Uint8Array]>,
  cacheEntry: readonly [string, Uint8Array],
  signal: AbortSignal,
): Promise<OutputLease> {
  const parent = path.dirname(root);
  const token = randomUUID();
  const lockDir = getOutputLockDir(root);
  const ownerName = `owner-${token}.json`;
  // The lock is installed by renaming a private directory that already holds its owner file, so a visible
  // lock always names its owner and no process ever writes into a lock directory it does not hold.
  const candidate = `${lockDir}.${token}`;
  const staging = path.join(parent, `.icon-studio-staging-${token}`);
  let isLocked = false;

  try {
    throwIfAborted(signal);
    await mkdir(candidate, { recursive: true });
    await writeFile(path.join(candidate, ownerName), JSON.stringify({ pid: process.pid, host: os.hostname() }));
    const deadline = Date.now() + LockTimeoutMs;
    while (!(await tryInstallLock(candidate, lockDir))) {
      throwIfAborted(signal);
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for the output lock ${lockDir}; delete it if no build is running`);
      }
      if (!(await tryReclaimAbandonedLock(lockDir))) {
        await setTimeout(LockRetryDelayMs, undefined, { signal });
      }
    }
    isLocked = true;

    for (const [name, bytes] of [...artifactEntries, cacheEntry]) {
      throwIfAborted(signal);
      const target = path.join(staging, 'new', name);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    throwIfAborted(signal);
    return { staging, lockDir, ownerFile: path.join(lockDir, ownerName) };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    await rm(candidate, { recursive: true, force: true }).catch(() => undefined);
    if (isLocked) {
      await releaseLock(lockDir, path.join(lockDir, ownerName));
    }
    throw error;
  }
}

/** Renames `candidate` to `lockDir`, returning false while another holder's lock occupies it. */
async function tryInstallLock(candidate: string, lockDir: string): Promise<boolean> {
  try {
    await rename(candidate, lockDir);
    return true;
  } catch (error) {
    // POSIX reports an occupied directory as ENOTEMPTY or EEXIST; Windows reports EPERM.
    if (hasErrorCode(error, 'ENOTEMPTY', 'EEXIST', 'EPERM')) {
      return false;
    }
    throw error;
  }
}

async function releaseLease(lease: OutputLease): Promise<void> {
  await rm(lease.staging, { recursive: true, force: true }).catch(() => undefined);
  await releaseLock(lease.lockDir, lease.ownerFile);
}

/** Removes this holder's owner file, then the lock directory unless a new holder has already taken it over. */
async function releaseLock(lockDir: string, ownerFile: string): Promise<void> {
  await unlink(ownerFile).catch(() => undefined);
  await rmdir(lockDir).catch(() => undefined);
}

function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) {
    throw new Error('Commit cancelled');
  }
}

/**
 * Removes the lock at `lockDir` when every owner it names is a dead process on this host, and returns whether
 * the lock is gone. Only the inspected owner files are unlinked, and `rmdir` refuses a directory that a new
 * holder has since installed, so a live lock is never removed.
 */
export async function tryReclaimAbandonedLock(lockDir: string): Promise<boolean> {
  const entries = await readdir(lockDir).catch(ignoreMissing);
  if (entries === undefined) {
    return true;
  }
  const ownerFiles = entries.map((entry) => path.join(lockDir, entry));
  const verdicts = await Promise.all(ownerFiles.map((file) => isAbandonedOwnerFile(file)));
  if (verdicts.includes(false)) {
    return false;
  }
  await Promise.all(ownerFiles.map((file) => unlink(file).catch(ignoreMissing)));
  try {
    await rmdir(lockDir);
    return true;
  } catch (error) {
    // A new holder installed its lock after the owners were inspected.
    if (hasErrorCode(error, 'ENOTEMPTY', 'EEXIST')) {
      return false;
    }
    ignoreMissing(error);
    return true;
  }
}

async function isAbandonedOwnerFile(file: string): Promise<boolean> {
  const json = await readFile(file, 'utf8').catch(ignoreMissing);
  if (json === undefined) {
    // Its holder released the lock, or another process reclaimed it.
    return true;
  }
  // An owner on another host, or a file this compiler did not write, cannot be checked, so it stays.
  const owner = Option.getOrUndefined(Schema.decodeUnknownOption(LockOwnerSchema)(json));
  return owner?.host === os.hostname() && isProcessDead(owner.pid);
}

function isProcessDead(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasErrorCode(error, 'ESRCH');
  }
}

/** Swallows ENOENT, so a path that vanished reads as `undefined`, and rethrows every other error. */
function ignoreMissing(error: unknown): undefined {
  if (hasErrorCode(error, 'ENOENT')) {
    return undefined;
  }
  throw error;
}

function hasErrorCode(error: unknown, ...codes: ReadonlyArray<string>): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && codes.includes(String(error.code));
}

// A relative path can still escape the output tree through a symlink below the root.
async function checkParents(root: string, names: Iterable<string>) {
  const checked = new Set<string>();
  for (const name of names) {
    let parent = path.dirname(path.join(root, name));
    while (parent !== root && !checked.has(parent)) {
      checked.add(parent);
      const stat = await lstat(parent).catch(ignoreMissing);
      if (stat?.isSymbolicLink()) {
        throw new Error('Refusing to write through a symbolic link: ' + parent);
      }
      parent = path.dirname(parent);
    }
  }
}

async function publishStagedFiles(
  root: string,
  staging: string,
  artifactEntries: ReadonlyArray<readonly [string, Uint8Array]>,
  cacheEntry: readonly [string, Uint8Array],
): Promise<ReadonlyArray<string>> {
  const allEntries = [...artifactEntries, cacheEntry];
  const stagedDir = path.join(staging, 'new');
  const backupDir = path.join(staging, 'old');

  const emitted = new Set(allEntries.map(([name]) => normalize(name)));
  const owned = await readOwnedPaths(root);
  const stale = [...owned].filter((name) => !emitted.has(name) && isInside(root, name));
  await checkParents(root, [...emitted, ...stale]);

  // Each step is recorded so a failure can put back exactly what was there before.
  const replaced: Array<{ readonly name: string; readonly hadPrevious: boolean }> = [];
  const removed: Array<string> = [];
  const replaceFile = async (name: string) => {
    const destination = path.join(root, name);
    const previous = await lstat(destination).catch(() => undefined);
    if (previous && !previous.isFile()) {
      throw new Error(`${destination} exists and is not a file`);
    }
    if (previous) {
      if (!owned.has(normalize(name))) {
        throw new Error('Refusing to overwrite a file outside the previous build: ' + destination);
      }
      await moveInto(destination, path.join(backupDir, name));
    }
    replaced.push({ name, hadPrevious: previous !== undefined });
    await mkdir(path.dirname(destination), { recursive: true });
    await rename(path.join(stagedDir, name), destination);
  };
  try {
    await mkdir(root, { recursive: true });
    for (const [name] of artifactEntries) {
      await replaceFile(name);
    }
    for (const name of stale) {
      const destination = path.join(root, name);
      const previous = await lstat(destination).catch(() => undefined);
      if (!previous?.isFile()) {
        continue;
      }
      await moveInto(destination, path.join(backupDir, name));
      removed.push(name);
    }
    // Publish the ownership cache last, after every artifact and stale removal is in place.
    await replaceFile(cacheEntry[0]);
  } catch (error) {
    await rollback(root, backupDir, replaced, removed);
    throw error;
  }
  await Promise.all(removed.map((name) => removeEmptyParents(root, path.dirname(path.join(root, name)))));
  return artifactEntries.map(([name]) => name);
}

async function rollback(
  root: string,
  backupDir: string,
  replaced: ReadonlyArray<{ readonly name: string; readonly hadPrevious: boolean }>,
  removed: ReadonlyArray<string>,
) {
  for (const name of removed.toReversed()) {
    await moveInto(path.join(backupDir, name), path.join(root, name)).catch(() => undefined);
  }
  for (const { name, hadPrevious } of replaced.toReversed()) {
    const destination = path.join(root, name);
    if (hadPrevious) {
      await moveInto(path.join(backupDir, name), destination).catch(() => undefined);
      continue;
    }
    await rm(destination, { force: true }).catch(() => undefined);
    await removeEmptyParents(root, path.dirname(destination));
  }
}

async function readOwnedPaths(root: string) {
  const cache = path.join(root, CacheFileName);
  const stat = await lstat(cache).catch(ignoreMissing);
  if (!stat) {
    return new Set<string>();
  }
  if (!stat.isFile()) {
    throw new Error(cache + ' exists and is not a file');
  }
  const prior = Option.getOrUndefined(Schema.decodeUnknownOption(OwnershipSchema)(await readFile(cache, 'utf8')));
  if (!prior || prior.files.some((name) => !isInside(root, name) || normalize(name) !== name)) {
    throw new Error('Refusing to replace an invalid output cache: ' + cache);
  }
  return new Set([CacheFileName, ...prior.files]);
}

async function moveInto(from: string, to: string) {
  await mkdir(path.dirname(to), { recursive: true });
  await rename(from, to);
}

/** Removes `dir` and its ancestors below `root` while they are empty. */
async function removeEmptyParents(root: string, dir: string) {
  let current = dir;
  while (current !== root && isInside(root, path.relative(root, current))) {
    const children = await readdir(current).catch(() => undefined);
    if (children === undefined || children.length > 0) {
      return;
    }
    await rmdir(current).catch(() => undefined);
    current = path.dirname(current);
  }
}

function normalize(name: string) {
  return path.posix.normalize(name.split(path.sep).join('/'));
}

/** True when the relative path `name` stays strictly inside `root`. */
function isInside(root: string, name: string) {
  if (name === '' || path.isAbsolute(name) || path.win32.isAbsolute(name)) {
    return false;
  }
  const relative = path.relative(root, path.resolve(root, name));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function toIoError(target: string, cause: unknown) {
  return new IoError({
    path: target,
    message: `Cannot write ${target}: ${cause instanceof Error ? cause.message : String(cause)}`,
    cause,
  });
}
