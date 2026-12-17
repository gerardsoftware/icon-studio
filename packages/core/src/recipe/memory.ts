import { Effect } from 'effect';

import { IoError } from '#errors';
import type { AssetError, RecipeError } from '#errors';
import { parseRecipeJson, resolveRecipe } from './resolve.ts';
import type { RecipeSource, ResolvedRecipe } from './resolve.ts';

export interface MemoryRecipeOptions {
  /** Where the recipe sits among `files`, such as `icons/icon.json`. Relative `src` paths resolve from its folder. */
  readonly recipePath?: string;
}

const DefaultRecipePath = 'icon.json';

/**
 * Resolves a recipe whose files live in memory, as a browser holds uploads. `input` is the parsed recipe, its JSON
 * text or its bytes; `files` maps paths relative to the recipe folder's root, with `/` separators, to contents.
 */
export const resolveRecipeFromMemory = Effect.fn('resolveRecipeFromMemory')(function* (
  input: unknown,
  files: ReadonlyMap<string, string | Uint8Array>,
  options: MemoryRecipeOptions = {},
): Effect.fn.Return<ResolvedRecipe, RecipeError | AssetError | IoError> {
  const sourcePath = normalizePath(options.recipePath ?? DefaultRecipePath);
  const slash = sourcePath.lastIndexOf('/');
  const baseDir = slash === -1 ? '' : sourcePath.slice(0, slash);
  const recipeBytes = toBytes(input);
  const raw = typeof input === 'string' || isBytes(input) ? yield* parseRecipeJson(recipeBytes, sourcePath) : input;

  const contents = new Map<string, Uint8Array>();
  for (const [key, value] of files) {
    contents.set(normalizePath(key), typeof value === 'string' ? new TextEncoder().encode(value) : value);
  }
  const source: RecipeSource = {
    sourcePath,
    baseDir,
    recipeBytes,
    readFile: (path) => {
      const fullPath = normalizePath(baseDir === '' ? path : `${baseDir}/${path}`);
      const bytes = contents.get(fullPath);
      if (bytes === undefined) {
        return Effect.fail(
          new IoError({ path: fullPath, message: `Cannot read ${fullPath}: no such file was provided` }),
        );
      }
      const key = baseDir === '' ? fullPath : relativeTo(baseDir, fullPath);
      return Effect.succeed({ key, label: fullPath, bytes });
    },
  };
  return yield* resolveRecipe(raw, source);
});

/** The recipe bytes to hash: the text or bytes given, or canonical JSON of an object. */
function toBytes(input: unknown) {
  if (isBytes(input)) {
    return input;
  }
  return new TextEncoder().encode(typeof input === 'string' ? input : JSON.stringify(input));
}

/** Resolves `.` and `..` segments and backslashes, without a leading `./` or `/`. */
function normalizePath(path: string) {
  const segments: Array<string> = [];
  for (const segment of path.replaceAll('\\', '/').split('/')) {
    if (segment === '..' && segments.length > 0 && segments.at(-1) !== '..') {
      segments.pop();
    } else if (segment === '..') {
      segments.push('..');
    } else if (segment !== '' && segment !== '.') {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

function relativeTo(baseDir: string, path: string) {
  const base = baseDir.split('/');
  const target = path.split('/');
  let shared = 0;
  while (shared < base.length && base[shared] === target[shared]) {
    shared++;
  }
  return [...base.slice(shared).map(() => '..'), ...target.slice(shared)].join('/');
}

/** Whether a value is a `Uint8Array`, including a Node `Buffer`. */
function isBytes(value: unknown): value is Uint8Array {
  return Object.prototype.toString.call(value) === '[object Uint8Array]';
}
