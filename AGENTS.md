# Icon Studio

## Local Development

Read [Contributing](CONTRIBUTING.md) for [local setup](CONTRIBUTING.md#local-setup), package responsibilities, and [checks and tests](CONTRIBUTING.md#checks-and-tests). Run commands from the repository root.

- For artwork changes, follow the [Icon Studio workflow](skills/icon-studio/SKILL.md). Use a separate output directory to preserve earlier builds.
- For schema changes, follow [Recipe Changes](CONTRIBUTING.md#recipe-changes) to regenerate and verify the editor schema.
- For [web sessions](CONTRIBUTING.md#web-editor), check `pnpm exec localtree status` for the current worktree’s URL. Reuse a running session. Otherwise, start one with `pnpm dev:web --detach`.
- After verification, run `pnpm exec localtree stop` only for a session you started. Leave reused sessions running.
- To find Localtree guides, run `pnpm exec localtree skills list`.
