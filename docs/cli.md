# CLI Reference

After [installation](../README.md#installation), run `npm exec -- icon-studio` to list commands. For command options and examples, run `npm exec -- icon-studio <command> --help`.

In npm scripts, use `icon-studio` or its alias `icon`.

## Commands

| Command             | Result                                                                   | Options                                                                           |
| ------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `init [directory]`  | Creates `icon.json` and three SVGs in `branding/` by default.            | `--name`, `--force`, `--interactive`                                              |
| `validate <recipe>` | Checks artwork, layers, overrides, and derived assets without rendering. |                                                                                   |
| `preview <recipe>`  | Writes a 1024 × 1024 PNG to `preview.png` by default.                    | `--out`, `--size`, `--variant`, `--enclosure`, `--target`, `--contact-sheet`      |
| `build <recipe>`    | Uses the directory containing the recipe as the default build root.      | `--out-dir`, `--out`, `--targets`, `--manifest`, `--no-manifest`, `--interactive` |
| `doctor`            | Checks Node.js, sharp, the renderer, and optional Xcode tools.           |                                                                                   |

Every command accepts `--help`, `--version`, and `--json`. Commands run without prompts by default. Interactive mode requires a terminal and cannot run with `--json`.

Use `init --force` only if you intend to overwrite the starter files.

## Previews

For a single PNG, choose a size from 16 to 4096 px. Use `--variant <id>` to inspect a named color variant. Use `--target` to apply a platform’s assignments and geometry.

```sh
npm exec -- icon-studio preview branding/icon.json --target windows --size 256 --out windows.png
```

A contact sheet shows the icon at 16, 32, 48, 192, and 512 px on light and dark backgrounds. With `--contact-sheet`, `--target` affects only the size comparisons. Each mask uses its own platform settings.

To inspect packaged files, open [Build in Icon Studio](editor.md#build-and-export) or check the build directory. A custom favicon, for example, can differ from the composition in the contact sheet.

## Target Selection

Omit `targets` from the recipe to build all platforms. Otherwise, the CLI builds the listed, enabled targets. An explicit `--targets` list replaces that selection for one build. The build also includes [custom exports](configuration.md#custom-exports).

```sh
npm exec -- icon-studio build branding/icon.json --targets web,pwa --out dist/site-icons
```

Use `web` for favicons and `pwa` for app icons and the optional web app manifest. Both default to the `web/` subdirectory. The other targets are `android`, `ios`, `windows`, and `macos`.

Set [output directories](configuration.md#output-directories) in the recipe. A relative `output.dir` starts in the recipe directory. Pass `--out-dir` (alias `--out`) to override the root for one run. The flag resolves relative to the directory where you run the command.

**Use separate output directories to keep different builds.** Rebuilding a subset in the same directory removes earlier outputs for omitted platforms. See [Repeated Builds](configuration.md#repeated-builds) for cleanup and recovery.

## Build Reports

Choose the output you need for automation or later inspection.

| Flags               | Result                                                                   |
| ------------------- | ------------------------------------------------------------------------ |
| `--json`            | Print the build result, including file records, on stdout.               |
| `--manifest`        | Save the full report as `build-manifest.json` in the build root.         |
| `--json --manifest` | Print the result and include the absolute report path in `manifestPath`. |
| `--no-manifest`     | Skip the report file even when the recipe enables it.                    |

For example, save a report with input hashes and renderer details while returning the file list to CI.

```sh
npm exec -- icon-studio build branding/icon.json --json --manifest
```

By default, `output.manifest` is `false`. To generate `manifest.webmanifest` for an installable app, enable [`targets.pwa.manifest`](configuration.md#pwa-manifest) separately.

## JSON Output

For automation, pass `--json`. Parse the single JSON object on stdout even when the command fails. Check `ok` before reading the command result.

| Exit Code | Meaning                                                  | Next Step                                                    |
| --------- | -------------------------------------------------------- | ------------------------------------------------------------ |
| `0`       | Success                                                  | Review the result and any warnings.                          |
| `1`       | Validation, rendering, packaging, or environment failure | Check `error.code`, `error.message`, and any reported paths. |
| `2`       | Invalid arguments                                        | Run the command with `--help`.                               |

For `validate`, read `report.warnings`. For `preview` and `build`, read `warnings` at the top level.

For `build`, each entry in `files` describes a platform file or custom export. Join its `path` to `outDir` to locate it on disk. The [Node API](api.md#build-result) returns the same file records.

This abbreviated example shows one file from a build with `--json` and no saved report.

```json
{
  "ok": true,
  "command": "build",
  "outDir": "/app/branding",
  "manifestPath": null,
  "files": [
    {
      "path": "web/favicon-32.png",
      "target": "web",
      "format": "png",
      "width": 32,
      "height": 32,
      "alpha": "preserve",
      "bytes": 1827,
      "sha256": "dad70dc85f1c35cdc38d16ae4d3761cb0ef3a3d6aaa5c47a84865f6dfc3e3531"
    }
  ],
  "integration": ["…"],
  "warnings": []
}
```

The `bytes` field gives the file size in bytes. For ICO and ICNS files, dimensions describe the largest image. The `alpha` policy is `opaque`, `preserve`, or `null` when unspecified.

### Errors

On failure, `error` contains `tag`, `code`, and `message`. Depending on the failure, it can also include `issues`, `details`, `hint`, and `path`.

```json
{
  "ok": false,
  "command": "validate",
  "error": {
    "tag": "RecipeError",
    "code": "invalid_recipe",
    "message": "/app/branding/icon.json: Invalid recipe: layers.0.opacity: Expected a value between 0 and 100",
    "issues": [
      { "path": "layers.0.opacity", "message": "Expected a value between 0 and 100", "code": "invalid_value" }
    ],
    "path": "/app/branding/icon.json"
  }
}
```

Layer indexes start at zero. To fix `layers.0.opacity`, set the first layer’s opacity between 0 and 100. Run `validate` again.
