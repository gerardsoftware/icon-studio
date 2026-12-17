# Contributing to Icon Studio

## Local Setup

Install Node.js 24 or later, Git 2.31 or later, and pnpm. Use the pnpm version in [`package.json`](package.json) under `packageManager`. With mise, run `mise install` to use the [CI tool versions](mise.toml).

Run these commands from the repository root.

```sh
pnpm install
pnpm exec arc sync --yes --no-update
pnpm dev doctor
pnpm dev validate examples/minimal/icon.json
```

`arc sync` installs the skills in [agents.toml](.agents/agents.toml) without checking for updates. Rerun it when the manifest changes.

`doctor` checks Node.js, sharp, and the Liquid Glass renderer. Follow the suggested fix for any failed check. The Xcode check is optional and runs only on macOS.

## Workspace Commands

| Command                   | Purpose                                                   |
| ------------------------- | --------------------------------------------------------- |
| `pnpm dev`                | Show help for the CLI running from source.                |
| `pnpm dev build <recipe>` | Generate icons from a recipe.                             |
| `pnpm dev:web`            | Start the web editor through Localtree.                   |
| `pnpm build:icons`        | Rebuild the shared project icon, favicons, and PWA icons. |
| `pnpm build`              | Build the workspace packages, editor, and offline worker. |

### Project Icons

Edit the embedded artwork or `targets.pwa.manifest` in [assets/icon.json](assets/icon.json), then run `pnpm build:icons`. This generates [assets/icon.svg](assets/icon.svg) and [assets/logo.svg](assets/logo.svg) and refreshes the favicons, PWA icons, and web app manifest in [apps/web/public](apps/web/public). Vite serves that directory at the site root.

Keep the root `.icon-studio-cache.json` with the generated icons so fresh checkouts can rebuild them safely. Use `--out-dir dist/test-icons` for experiments.

### CLI and Node API

To run the [CLI examples](docs/cli.md) from source, replace `npm exec -- icon-studio` with `pnpm dev`. You can try CLI changes without rebuilding the package.

```sh
pnpm dev build examples/minimal/icon.json --manifest --out dist/icons
```

Check `dist/icons/build-manifest.json` for the selected targets, files, warnings, and integration steps. Use separate output directories to compare builds. A successful build removes obsolete files from the previous build.

Use the [minimal example](examples/minimal/icon.json) to check a single SVG layer. Use [Glass Layers](examples/glass-layers/README.md) to check overlapping artwork, glass effects, and platform overrides.

### Web Editor

1. Run `pnpm exec localtree status` to check the current worktree.
2. Reuse a running session. If none exists, run `pnpm dev:web --detach`.
3. Open the URL from `pnpm exec localtree status`. The browser starts the render worker automatically.
4. When you finish, run `pnpm exec localtree stop` only for a session you started.

For a foreground session, run `pnpm dev:web`. Press Ctrl+C to stop it.

The [web editor](docs/editor.md) saves projects in IndexedDB. Each browser profile and origin has its own project library. The standalone server (`pnpm --filter @icon-studio/web dev` on port 12704) uses a different origin from Localtree.

To move a project between origins, choose **Recipe → Download**. At the other address, choose **Open → From icon.json**.

| Localtree Task                | Command                               |
| ----------------------------- | ------------------------------------- |
| Find other worktrees and URLs | `pnpm exec localtree list`            |
| Diagnose startup              | `pnpm exec localtree doctor`          |
| Inspect web logs              | `pnpm exec localtree logs web`        |
| List available guides         | `pnpm exec localtree skills list`     |
| Read the core workflow        | `pnpm exec localtree skills get core` |

## Where to Make Changes

| Directory                        | Package             | Responsibility                                                        |
| -------------------------------- | ------------------- | --------------------------------------------------------------------- |
| [`apps/cli`](apps/cli)           | `icon-studio`       | CLI commands, terminal output, and the public Node API                |
| [`packages/core`](packages/core) | `@icon-studio/core` | Recipe validation, rendering, platform packaging, and build manifests |
| [`apps/web`](apps/web)           | `@icon-studio/web`  | Editor, local project library, and browser workers                    |

Keep behavior shared by the CLI and editor in core. Each package has a `tests/` directory for its own behavior.

### Recipe Changes

Edit the [runtime schema](packages/core/src/recipe/document-schema.ts) first. Regenerate the [JSON Schema](docs/icon.schema.json) used for editor completion.

```sh
node packages/core/scripts/schema.mjs
pnpm exec vp fmt docs/icon.schema.json
pnpm test packages/core/tests/document.test.ts
```

The document tests check that both schemas agree. For user-facing changes, update the [configuration guide](docs/configuration.md) and relevant examples.

### Rendering Changes

Core accepts a [custom renderer](docs/api.md#custom-renderers) in `previewIcon`, `buildIconsInMemory`, and `createRendererSession(engine, renderer)`. Each session keeps its renderer and cache. Create a new session when switching renderers.

Check the exported assets as well as the contact sheet. For example, a custom favicon can replace the composition in every Web output.

## Checks and Tests

Run these commands from the repository root. Build before testing because the CLI tests execute `apps/cli/dist/bin.js`.

```sh
pnpm check
pnpm build
pnpm test
```

- `pnpm check` checks formatting, lint rules, and types. The [pre-commit hook](.vite-hooks/pre-commit) also runs Vite+ on staged files and can apply fixes.
- `pnpm build` uses the Vite+ task cache. Run `pnpm exec vp run --last-details` after a build to inspect cache hits.
- To run one test file, pass its path to `pnpm test`. For example, run `pnpm test apps/cli/tests/cli.test.ts`.

## Testing a Local Package

To test the CLI and Node API in another project, build and pack the local package.

```sh
pnpm build
pnpm --dir apps/cli pack --pack-destination ../../dist
```

In a separate test project, run `npm install --save-dev <archive-path>` with the path printed by `pack`. Try the [first build](README.md#first-build) and [Node API example](README.md#node-api) there.

## Changesets and Releases

Run `pnpm exec changepress add` for a user-facing change. Choose the affected packages. Follow the [changeset example](.changeset/README.md).

```sh
pnpm exec changepress check
pnpm exec changepress plan
pnpm exec changepress preview --offline
pnpm exec changepress version --dry-run --offline
```

To prepare a release, run `pnpm version-packages`. This updates package versions, changelogs, and the lockfile. Review the changes before committing. Publishing is a separate step.

## Cloudflare Workers

[Alchemy](alchemy.run.ts) builds the web editor and serves `apps/web/dist/client` as a single-page application. The production Worker is `icon-studio`. Other stages use generated names.

1. Run `pnpm exec alchemy profile edit` to connect your Cloudflare account.
2. Run `pnpm exec alchemy plan --stage prod` to review the changes.
3. Run `pnpm exec alchemy deploy --stage prod` to deploy the editor.
4. Open the `home` URL from the deployment output.

The stack stores deployment state in the account’s `alchemy` Worker. On first use, Alchemy may prompt to create that Worker. The editor keeps projects in the browser. Download a backup before switching origins.

### GitHub Actions

Set the repository secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` before the first deployment. Use credentials for the account that owns the state Worker.

[CI](.github/workflows/ci.yml) checks changesets, builds the workspace, runs tests, and packs the CLI. Pull requests stop there. Successful pushes to `main` deploy the web editor. You can also run the workflow manually on `main`.
