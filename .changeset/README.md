# Writing Changesets

Run `pnpm exec changepress add` from the workspace root. Select the affected packages and version bumps.

Use `icon-studio` for changes to the CLI or Node API. Use `@icon-studio/web` for editor changes and `@icon-studio/core` for shared logic.

```markdown
---
'icon-studio': patch
---

## Bug Fixes

### Relative Artwork Paths

Build icons from any working directory. The CLI now resolves linked artwork from the recipe’s directory.
```

Describe the change from the user’s perspective. Include migration steps for breaking changes. [Check and preview the release](../CONTRIBUTING.md#changesets-and-releases) before committing.
