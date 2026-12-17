<picture>
  <source type="image/svg+xml" srcset="https://raw.githubusercontent.com/gerardsoftware/icon-studio/main/assets/icon.svg">
  <img src="https://raw.githubusercontent.com/gerardsoftware/icon-studio/main/apps/web/public/icon-192.png" width="80" height="80" alt="">
</picture>

# Icon Studio

Build favicons, launcher icons, and desktop icons from one `icon.json` recipe. Run the `icon-studio` CLI or import [`defineIcon`](#node-api) in JavaScript or TypeScript.

Define layers, gradients, and Liquid Glass effects in the recipe. Icon Studio renders locally without a browser or an app framework.

## Installation

Icon Studio requires Node.js 24 or later. Install the CLI and Node API in your project.

```sh
npm install --save-dev icon-studio
```

## First Build

If you already have a recipe, skip `init` and use your recipe’s path below. Otherwise, create a starter recipe and three editable SVG files in `branding/`.

```sh
npm exec -- icon-studio init branding --name "My App"
```

Replace `branding/symbol.svg` with your logo. Adjust `background.svg` and `accent.svg` as needed. Run the build from your project root.

```sh
npm exec -- icon-studio build branding/icon.json --out dist/icons
```

Find the generated files in `dist/icons/`. After editing a layer, repeat the build to update every enabled target.

The CLI prints warnings and integration steps. Add [`--json`](docs/cli.md#json-output) for a structured file list or [`--manifest`](docs/cli.md#build-reports) to save a build report.

## Platform Outputs

| Target                                 | Generated Assets                                                                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------- |
| [`web`](docs/platforms.md#web-and-pwa) | PNG and ICO favicons, SVG for vector artwork, and HTML links                             |
| [`pwa`](docs/platforms.md#web-and-pwa) | Standard and maskable PNGs, Apple Touch icon, and optional web app manifest              |
| [`android`](docs/platforms.md#android) | Adaptive layers, legacy launcher icons, XML resources, and an optional themed silhouette |
| [`ios`](docs/platforms.md#ios)         | Layered `.icon` bundle and `AppIcon.appiconset`                                          |
| [`windows`](docs/platforms.md#windows) | Multi-resolution ICO                                                                     |
| [`macos`](docs/platforms.md#macos)     | Layered `.icon` bundle and multi-resolution ICNS                                         |

To build a subset, list the targets in one command. Use separate output directories to keep different builds.

```sh
npm exec -- icon-studio build branding/icon.json --targets web,pwa --out dist/site-icons
```

A successful build removes [obsolete files](docs/configuration.md#repeated-builds) from the same output directory. A failed build preserves the previous output.

## Recipes

Save artwork inside `icon.json` or link to local SVG, PNG, and JPEG files. Linked paths start in the recipe’s directory.

Try either example by copying its `icon.json` into your project. Both contain all their artwork.

- [Minimal](examples/minimal/icon.json) places a glass star over a gradient.
- [Glass Layers](examples/glass-layers/README.md) adds overlapping artwork, a custom favicon, and an Android silhouette.

See [Recipe Configuration](docs/configuration.md) for variables, variants, and custom exports. Use the [JSON Schema](docs/icon.schema.json) for editor completion.

## CLI

Validate your recipe and inspect a contact sheet before building.

```sh
npm exec -- icon-studio validate branding/icon.json
npm exec -- icon-studio preview branding/icon.json --contact-sheet --out preview.png
```

Run `npm exec -- icon-studio doctor` to check your installation. See the [CLI Reference](docs/cli.md) for options, exit codes, and JSON output.

## Node API

Save this script as `build-icons.mjs` and run `node build-icons.mjs` from your project root.

```js
import { defineIcon } from 'icon-studio';

const icon = defineIcon({ recipe: 'branding/icon.json' });
const { outDir, files } = await icon.build({ only: ['web', 'pwa'], dir: 'dist/site-icons' });

console.log(
  outDir,
  files.map((file) => file.path),
);
```

You can also define icons directly in JavaScript or TypeScript. See the [Node API](docs/api.md) for composition, build options, file records, and custom renderers.

## Agent Skill

The package includes the [Icon Studio skill](skills/icon-studio/SKILL.md) for creating, validating, and building recipes. Run one of these commands from your project root.

| Tool                                                                                      | Command           | Next Step                                            |
| ----------------------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------- |
| [pnpm 12.11 or later](https://pnpm.io/agent-skills)                                       | `pnpm approve`    | Approve the skill from the `icon-studio` dependency. |
| [skills.sh](https://github.com/vercel-labs/skills/blob/main/docs/commands.md#skills-sync) | `npx skills sync` | Review the skills found in installed dependencies.   |

## Attribution

Icon Studio adapts the Liquid Glass materials, renderer recipe, and Apple bundle format from [Liquid Composer](https://github.com/frontedu/liquid-composer) v2.1.0. See [Third-Party Notices](THIRD_PARTY_NOTICES.md) for copyright and license terms.
