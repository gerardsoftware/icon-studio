import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { Effect } from 'effect';

import { IoError } from '#errors';
import { IconDocumentVersion } from '#recipe/document-schema';
import type { IconDocument } from '#recipe/document-schema';

export interface InitOptions {
  readonly directory: string;
  /** The icon name in the recipe. Defaults to `App Icon`. */
  readonly name?: string;
  /** Replace files that already exist. */
  readonly force?: boolean;
}

export interface InitResult {
  readonly directory: string;
  readonly recipePath: string;
  /** Written paths, relative to `directory`. */
  readonly files: ReadonlyArray<string>;
}

/** The recipe file `initIconProject` writes. */
export const RecipeFileName = 'icon.json';

/**
 * Writes a starter project: `icon.json` and three 1024 × 1024 SVG layers. The default look is restrained, with
 * subtle depth and no refraction, so the icon stays legible on every platform before it is tuned.
 */
export const initIconProject = Effect.fn('initIconProject')(function* (
  options: InitOptions,
): Effect.fn.Return<InitResult, IoError> {
  const directory = path.resolve(options.directory);
  const files: ReadonlyArray<readonly [string, string]> = [
    [RecipeFileName, `${JSON.stringify(createStarterConfig(options.name ?? 'App Icon'), null, 2)}\n`],
    ['background.svg', BackgroundSvg],
    ['symbol.svg', SymbolSvg],
    ['accent.svg', AccentSvg],
  ];

  if (!options.force) {
    const existing: Array<string> = [];
    for (const [name] of files) {
      if (yield* exists(path.join(directory, name))) {
        existing.push(name);
      }
    }
    if (existing.length > 0) {
      return yield* Effect.fail(
        new IoError({
          path: path.join(directory, existing[0] ?? RecipeFileName),
          message: `${existing.join(', ')} already exist in ${directory}; pass force to overwrite`,
        }),
      );
    }
  }

  yield* Effect.tryPromise({
    try: async () => {
      await mkdir(directory, { recursive: true });
      for (const [name, content] of files) {
        await writeFile(path.join(directory, name), content, { flag: options.force ? 'w' : 'wx' });
      }
    },
    catch: (cause) =>
      new IoError({
        path: directory,
        message: `Cannot write the starter project: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      }),
  });
  return {
    directory,
    recipePath: path.join(directory, RecipeFileName),
    files: files.map(([name]) => name),
  };
});

function exists(filePath: string) {
  return Effect.promise(() =>
    access(filePath).then(
      () => true,
      () => false,
    ),
  );
}

function createStarterConfig(name: string): IconDocument {
  return {
    $version: IconDocumentVersion,
    name,
    assets: {
      plate: { src: 'background.svg' },
      symbol: { src: 'symbol.svg' },
      accent: { src: 'accent.svg' },
    },
    background: { fill: { asset: 'plate' } },
    foreground: 'symbol',
    layers: [
      {
        id: 'symbol',
        name: 'Symbol',
        type: 'image',
        asset: 'symbol',
        effects: {
          glass: { specular: true, specularIntensity: 60, refraction: false, blur: false, shadow: 30 },
        },
      },
      {
        id: 'accent',
        name: 'Accent',
        type: 'image',
        asset: 'accent',
        opacity: 90,
        effects: { glass: { specular: true, specularIntensity: 40, shadow: false } },
      },
    ],
  };
}

const BackgroundSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs>
    <linearGradient id="plate" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#4A8BE0"/>
      <stop offset="1" stop-color="#1F4E9C"/>
    </linearGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#plate)"/>
</svg>
`;

const SymbolSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <path d="M512 232 L752 704 H272 Z" fill="#FFFFFF"/>
</svg>
`;

const AccentSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <circle cx="512" cy="512" r="360" fill="none" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="24"/>
</svg>
`;
