# @icon-studio/web

## 0.2.0

### New Features

- **Shared Rendering for Studio and the CLI** — Studio previews and CLI exports now use the same OpenPencil and Skia renderer. Centered strokes on SVG shapes keep their full width at the edge of a layer without changing its scale. ([#3](https://github.com/gerardsoftware/icon-studio/pull/3))

  In Studio, double-click an unlocked path in the default design to drag its anchors and curve handles. Each drag is one undo step.

### Dependencies

- Updated `@icon-studio/core@0.2.0`.

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)

## 0.1.1

### Bug Fixes

- **Offline Service Worker Navigation** — Replace the custom service worker with `@vite-pwa/tanstack` so cached navigations serve `/` directly instead of failing on Cloudflare’s `/index.html` redirect.

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)

## 0.1.0

### New Features

- **Build Application Icons From One Recipe** — Use the CLI or Node API to generate icons for Web, PWA, Android, iOS, Windows, and macOS. Edit the same recipe in the browser and preview the exported artwork for each platform.

### Dependencies

- Updated `@icon-studio/core@0.1.0`.

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)
