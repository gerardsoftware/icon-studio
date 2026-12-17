---
name: icon-studio
description: 'Create, edit, validate, preview, or build icon.json projects with the icon-studio CLI. Use for web, PWA, Android, iOS, Windows, and macOS icons.'
---

# Icon Studio

Build platform icons from one recipe with the [Icon Studio CLI](../../docs/cli.md). Its TypeScript renderer runs locally without a browser.

## Build Workflow

Run commands from the project root with [Icon Studio installed](../../README.md#installation). In the Icon Studio source repository, replace `npm exec -- icon-studio` with `pnpm dev`.

Use `--json` for automation. Parse stdout even on failure. If `ok` is false, follow [Error Recovery](#error-recovery).

1. Run `npm exec -- icon-studio doctor --json` to check the environment.
2. Find the project’s `icon.json`. For a new project, run `npm exec -- icon-studio init branding --name "App Name" --json`.
3. Edit the [recipe and artwork](#recipe-and-artwork). Replace `branding/icon.json` below with the actual recipe path.
4. Run `npm exec -- icon-studio validate branding/icon.json --json`. Review `report.warnings`.
5. Run `npm exec -- icon-studio preview branding/icon.json --contact-sheet --out preview.png --json`. Inspect sizes and masks for clipping or poor contrast.
6. Run `npm exec -- icon-studio build branding/icon.json --json`. Use `--targets web,pwa` for a subset or `--manifest` to save a report.
7. Check the requested outputs in `files`. Resolve each `path` from `outDir`. Report the output directory, warnings, and integration steps.

Use `init --force` only with permission to overwrite existing files. To preserve an earlier build, choose a separate root with `--out-dir`. See [Repeated Builds](../../docs/configuration.md#repeated-builds) for cleanup and recovery.

## Recipe and Artwork

Start with `"$version": 1` and a `layers` array. Check the [JSON Schema](../../docs/icon.schema.json) for accepted keys. See [Glass Layers](../../examples/glass-layers/icon.json) for a complete recipe.

- Preserve embedded SVGs in `assets.<id>.svg`. Resolve linked artwork paths relative to `icon.json`.
- Prefer `viewBox="0 0 1024 1024"` for full-canvas artwork. For smaller SVGs, [set an explicit scale](../../docs/configuration.md#size-and-position) to control how much space they occupy.
- Convert text to outlines. Remove scripts, event handlers, and external references. Follow the [SVG rules](../../docs/configuration.md#svg-rules).
- Set the background in `background.fill`. Leave the area around each symbol transparent.
- Use `{ "type": "image", "src": "logo.svg" }` for a whole image. Declare shared artwork once in `assets`.
- For an individual SVG shape, reference its ID with `{ "type": "vector", "asset": "logo", "element": "dot" }`.
- List layers from front to back. Preserve layer IDs when renaming or reordering artwork.
- Reference a named color from `variables` with `"$brand"`. Put variant overrides under `variants.<id>.layers.<layerId>`. Assign variant IDs to [target slots](../../docs/configuration.md#target-overrides).

Use `effects.glass` for [glass effects](../../docs/configuration.md#glass-effects). For additional material guidance, consult the Liquid Composer skill from `frontedu/liquid-composer` if available.

## Platform Choices

Use [target settings](../../docs/configuration.md#target-overrides) to assign variants and adjust platform geometry.

| Target         | What to Check                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `web`          | Inspect the exported favicons at 16 and 32 px. A custom `favicon` SVG applies only to Default.                                   |
| `pwa`          | Keep essential artwork inside the centered safe circle with a radius of 40% of the canvas width.                                 |
| `android`      | For themed icons, assign a monochrome variant to `targets.android.monochrome`. Check `report.monochrome.ready` after validation. |
| `ios`, `macos` | Check `appleIconCompatibility.xcode` in the build manifest before recommending the layered bundle.                               |
| `windows`      | Check the ICO enclosure and small sizes.                                                                                         |

The contact sheet shows the composition. For SVG glass and custom favicon artwork, find the exported favicons in `files` by filtering on `target === "web"`. See [Platform Integration](../../docs/platforms.md) for installation steps.

## Error Recovery

Read `error.message` and any `error.hint`. Exit code 2 means invalid arguments. Run the command with `--help` to check its syntax.

For exit code 1, check `error.code`. A failed build preserves the previous output.

| `error.code`     | Action                                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `invalid_recipe` | Check the reported fields in `error.issues` or the requested render size. Validate again. |
| `invalid_asset`  | Inspect the artwork at `error.path`. Fix the reported issue in the source file.           |
| `renderer_error` | Run `npm exec -- icon-studio doctor --json` to check Node.js, sharp, and the renderer.    |
| `package_failed` | Check `error.details.target` and the corresponding platform settings.                     |
| `io_error`       | Check the path and permissions at `error.path`.                                           |
| `doctor_failed`  | Follow the `remediation` for each failed entry in `checks`.                               |
