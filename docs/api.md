# Node API

After [installation](../README.md#installation), use `defineIcon()` to load a recipe or describe an icon in code. Call `await icon.build()` to write every enabled target using the recipe’s output settings.

This example builds only Web and PWA assets and prints the absolute path of each PNG. Save it as `build-icons.mjs` or `build-icons.mts` in your project root.

```ts
import { join } from 'node:path';
import { defineIcon } from 'icon-studio';

const icon = defineIcon({ recipe: 'branding/icon.json' });
const { outDir, files } = await icon.build({
  only: ['web', 'pwa'],
  dir: 'dist/site-icons',
  targets: { web: '.', pwa: 'icons' },
});

for (const file of files) {
  if (file.format === 'png') {
    console.log(file.target, join(outDir, file.path), file.bytes);
  }
}
```

Run `node build-icons.mjs` for JavaScript or `node build-icons.mts` for TypeScript. To use `node --run icons`, add `"icons": "node build-icons.mts"` under `scripts` in `package.json`.

## Build Options

Use `only` to choose platforms and `targets` to choose their directories. The example writes `favicon.ico` to `dist/site-icons/` and `icon-512.png` to `dist/site-icons/icons/`.

| `icon.build()` option | Purpose                                                                       | Default                                                       |
| --------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `only`                | Select platforms for this build, even if the recipe disables them.            | All enabled platforms                                         |
| `dir`                 | Set the build root relative to the working directory or use an absolute path. | Recipe directory, or working directory for inline definitions |
| `targets`             | Set directories relative to `dir`. Use `.` for the root.                      | [Platform directories](platforms.md#platform-integration)     |
| `exports`             | Replace the standalone PNG or SVG exports for this build.                     | Recipe exports or none                                        |
| `manifest`            | Write `build-manifest.json` in the build root.                                | `false`                                                       |
| `renderer`            | Supply a [custom PNG renderer](#custom-renderers).                            | `LiquidGlassRenderer`                                         |

Set [`output`](configuration.md#output-directories) in the recipe or definition to reuse `dir`, `targets`, `exports`, and `manifest`. Pass those fields directly to `build()` to override them for one run.

## Compose Icons

Use the same fields as [`icon.json`](configuration.md). Inline definitions default to `$version: 1`. TypeScript users can check reusable objects with `satisfies IconDefinition`.

```ts
import { defineIcon, type IconDefinition } from 'icon-studio';

const base = {
  assets: { mark: { svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" fill="white"/></svg>' } },
  layers: [{ type: 'image', asset: 'mark' }],
  background: { fill: '#315BDB' },
  output: { dir: 'dist/icons' },
} satisfies IconDefinition;

const app = defineIcon(base);
const beta = defineIcon({ ...app, name: 'Beta', background: { fill: '#FF8200' } });

await app.build();
await beta.build({ dir: 'dist/beta' });
```

With `recipe`, each build rereads the file and applies your inline overrides. Artwork paths and `output.dir` resolve from the recipe folder. Without `recipe`, they resolve from the working directory. A relative `dir` passed to `build()` always starts in the working directory.

- Assets, variables, and variants merge by key.
- Platform settings and output directories merge by target.
- Other fields, including `layers` and `background`, replace the file value.

## Build Result

`icon.build()` returns a `Promise<BuildResult>`. It resolves after writing the files and rejects if the build fails.

| Field          | Value                                                                             |
| -------------- | --------------------------------------------------------------------------------- |
| `outDir`       | Absolute path to the build root.                                                  |
| `files`        | One `BuildArtifact` per platform or custom file, sorted by relative path.         |
| `warnings`     | Nonfatal issues found during the build.                                           |
| `manifest`     | The in-memory report, including `artifacts`, input hashes, and integration steps. |
| `manifestPath` | Absolute path to the saved report, or `null` when disabled.                       |

Each [file record](cli.md#json-output) includes `path`, `target`, `format`, `bytes`, `sha256`, `width`, `height`, and `alpha`. Dimensions and alpha policy are `null` when unavailable.

`files` and `manifest.artifacts` contain the same records. Both exclude the optional report and the hidden ownership cache.

## Custom Renderers

To change how Icon Studio renders PNGs, pass an `IconRenderer` to `icon.build({ renderer })`. The package exports the interface and the default `LiquidGlassRenderer`. Vector favicons and layered Apple documents use the source artwork.

| Member                               | Contract                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `info`                               | Supply `renderer`, `mode`, and an optional `version` for the manifest.                                                             |
| `renderPng(recipe, options, engine)` | Return a `Promise<Uint8Array>` containing a square PNG with side length `options.size`. Reject unsupported effects or appearances. |
| `createPreview(engine)`              | Optionally return a renderer for RGBA frames. Otherwise Studio decodes the PNG.                                                    |

When `options.bare` is true, draw only the supplied layers. Core already includes any required background layer.
