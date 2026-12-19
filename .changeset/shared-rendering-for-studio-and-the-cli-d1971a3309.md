---
'icon-studio': minor
'@icon-studio/core': minor
'@icon-studio/web': minor
---

## New Features

### Shared Rendering for Studio and the CLI

Studio previews and CLI exports now use the same OpenPencil and Skia renderer. Centered strokes on SVG shapes keep their full width at the edge of a layer without changing its scale.

In Studio, double-click an unlocked path in the default design to drag its anchors and curve handles. Each drag is one undo step.
