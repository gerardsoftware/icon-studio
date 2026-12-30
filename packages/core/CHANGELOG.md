# @icon-studio/core

## 0.3.0

### New Features

- **Vector Shape Controls** — Choose inside, center, or outside strokes on closed shapes. Set the weight, opacity, caps, joins, and dash pattern in Layer Properties. Adjust path fill rules, resize rectangles and ellipses, and round rectangle corners. ([#5](https://github.com/gerardsoftware/icon-studio/pull/5))

  Recipes now accept `strokePosition` on shapes and `stroke-dasharray` in their `paint` settings.

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)

## 0.2.0

### New Features

- **Shared Rendering for Studio and the CLI** — Studio previews and CLI exports now use the same OpenPencil and Skia renderer. Centered strokes on SVG shapes keep their full width at the edge of a layer without changing its scale. ([#3](https://github.com/gerardsoftware/icon-studio/pull/3))

  In Studio, double-click an unlocked path in the default design to drag its anchors and curve handles. Each drag is one undo step.

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)

## 0.1.0

### New Features

- **Build Application Icons From One Recipe** — Use the CLI or Node API to generate icons for Web, PWA, Android, iOS, Windows, and macOS. Edit the same recipe in the browser and preview the exported artwork for each platform.

### Contributors

[@gerardbalaoro](https://github.com/gerardbalaoro)
