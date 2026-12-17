import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { Effect } from 'effect';

import { IoError, RecipeError } from '#errors';
import type { AssetError } from '#errors';
import { IconDocumentSchema, IconDocumentVersion } from './document-schema.ts';
import type { IconDocument } from './document-schema.ts';
import { AllTargets, decode } from './schema.ts';
import { canonicalJson, parseRecipeJson, resolveRecipe } from './resolve.ts';
import type { RecipeSource, ResolvedRecipe } from './resolve.ts';

/** A complete inline document or overrides for an existing icon.json. */
export type IconDefinition =
  | (Omit<IconDocument, '$version'> & { readonly $version?: typeof IconDocumentVersion; readonly recipe?: never })
  | (Partial<IconDocument> & { readonly recipe: string });

function compose(base: IconDocument, overrides: Partial<IconDocument>) {
  const result = { ...base, ...overrides };
  if (overrides.variables) {
    result.variables = { ...base.variables, ...overrides.variables };
  }
  if (overrides.variants) {
    result.variants = { ...base.variants, ...overrides.variants };
  }
  if (overrides.assets) {
    result.assets = { ...base.assets, ...overrides.assets };
  }
  if (overrides.targets) {
    const targets = { ...base.targets };
    for (const name of AllTargets) {
      const settings = overrides.targets[name];
      if (settings) {
        targets[name] = { ...base.targets?.[name], ...settings };
      }
    }
    result.targets = targets;
  }
  if (overrides.output) {
    result.output = {
      ...base.output,
      ...overrides.output,
      targets: { ...base.output?.targets, ...overrides.output.targets },
    };
  }
  return result;
}

/** Reads a recipe file, validates it, and loads and validates every image it references. */
export const loadAndResolveRecipe = Effect.fn('loadAndResolveRecipe')(function* (
  input: string | IconDefinition,
): Effect.fn.Return<ResolvedRecipe, RecipeError | AssetError | IoError> {
  const { recipe, ...overrides } = typeof input === 'string' ? { recipe: input } : input;
  if (recipe !== undefined && (typeof recipe !== 'string' || !recipe.trim())) {
    return yield* Effect.fail(
      new RecipeError({
        message: 'recipe: Expected an icon.json path',
        issues: [{ path: 'recipe', message: 'Expected an icon.json path' }],
      }),
    );
  }
  const sourcePath = recipe === undefined ? '<inline>' : path.resolve(recipe);
  const baseDir = recipe === undefined ? process.cwd() : path.dirname(sourcePath);
  const { raw, recipeBytes } = yield* Effect.gen(function* () {
    if (recipe === undefined) {
      const raw = yield* decode(IconDocumentSchema, { $version: IconDocumentVersion, ...overrides }, '', sourcePath);
      return { raw, recipeBytes: new TextEncoder().encode(canonicalJson(raw)) };
    }
    const bytes = yield* readBytes(sourcePath);
    const parsed = yield* parseRecipeJson(bytes, sourcePath);
    if (!Object.keys(overrides).length) {
      return { raw: parsed, recipeBytes: bytes };
    }
    const base = yield* decode(IconDocumentSchema, parsed, '', sourcePath);
    // Validate the patch before merging, so unknown targets and malformed maps cannot disappear.
    yield* decode(IconDocumentSchema, { $version: IconDocumentVersion, layers: [], ...overrides }, '', sourcePath);
    const raw = compose(base, overrides);
    return { raw, recipeBytes: new TextEncoder().encode(canonicalJson(raw)) };
  });
  const source: RecipeSource = {
    sourcePath,
    baseDir,
    recipeBytes,
    readFile: (input) => {
      const filePath = path.resolve(baseDir, input);
      return Effect.map(readBytes(filePath), (bytes) => ({
        key: path.relative(baseDir, filePath).split(path.sep).join('/'),
        label: filePath,
        bytes,
      }));
    },
  };
  return yield* resolveRecipe(raw, source);
});

function readBytes(filePath: string) {
  return Effect.tryPromise({
    try: async () => new Uint8Array(await readFile(filePath)),
    catch: (cause) =>
      new IoError({
        path: filePath,
        message: `Cannot read ${filePath}: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      }),
  });
}
