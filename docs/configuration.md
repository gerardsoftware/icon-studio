# Recipe Configuration

Use one `icon.json` for the [CLI and Node API](../README.md) and the [web editor](editor.md). Every recipe needs `"$version": 1` and a `layers` array. List layers from front to back.

## First Icon

Save this example as `icon.json`. It includes the SVG, so you can build it without separate artwork files.

```json
{
  "$version": 1,
  "name": "My App",
  "background": { "fill": "#315BDB" },
  "assets": { "symbol": { "svg": "<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8' fill='white'/></svg>" } },
  "layers": [{ "type": "image", "asset": "symbol", "scale": 80 }]
}
```

With the [CLI installed](../README.md#installation), run `npm exec -- icon-studio validate icon.json` from that folder.

For editor completion, set `$schema` to a relative path or URL for the [JSON Schema](icon.schema.json). Studio preserves this optional reference on save and download. The compiler uses its built-in schema and never fetches the reference.

## Artwork

For a single image, set `src` on the `image` layer. Resolve file paths from the recipe’s folder. To reuse artwork, declare it once in `assets`. Reference its key with `asset` on each layer. Each layer keeps its own position, fill, and effects.

| Source                  | Asset Entry                                                                   |
| ----------------------- | ----------------------------------------------------------------------------- |
| Local SVG, PNG, or JPEG | `{ "src": "assets/logo.svg" }`                                                |
| Embedded SVG            | `{ "svg": "<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8'/></svg>" }` |
| Embedded raster image   | `{ "src": "data:image/png;base64,…" }`                                        |

- **Separate files.** Choose **Recipe → Linked → Download ZIP** in Studio. Extract `icon.json` and `assets/` together for version control. Choose **Open → Import Folder** to load the edited files.
- **Portable recipe.** Choose **Recipe → Embedded → Download JSON** in Studio. The downloaded file embeds each named asset once.

### SVG Rules

- Give every SVG a `viewBox` with positive width and height.
- Convert text to outlines.
- In `href` and CSS `url()`, use local fragments such as `#gradient` or embedded `data:` references.
- Remove scripts, event handlers, `foreignObject`, DOCTYPE declarations, and CSS imports.

A recipe can reference a local SVG file. The SVG itself cannot load other files or remote resources.

### Individual SVG Shapes

Studio saves supported shapes directly in `layers`. A circle becomes an `ellipse`, a rectangle becomes a `rectangle`, and lines, polygons, polylines, and paths become `path` layers. These layers need no `assets` entry.

For example, this layer draws a circle in the upper right of a 24 × 24 frame.

```json
{
  "type": "ellipse",
  "viewBox": [0, 0, 24, 24],
  "center": [18, 6],
  "width": 6,
  "height": 6,
  "paint": { "fill": "#FFD166" },
  "scale": 100
}
```

- `viewBox` sets the source coordinates as `[minX, minY, width, height]`. It defaults to `[0, 0, 1024, 1024]`. Use `viewport` for a separate SVG size in pixels as `[width, height]`.
- `center` positions a rectangle or ellipse within that frame. It defaults to the frame center.
- `transform` preserves SVG transforms such as `translate(4 8) scale(2)`.
- `paint` holds source SVG attributes, including inherited fills and strokes. Both `fill-rule` and `clip-rule` accept `evenodd` or `nonzero`. Use the layer’s `fill` to override the source color. Use `variants.<id>.layers.<layerId>.shape` to override geometry in one variant.

### Strokes

For closed shapes, set `strokePosition` to `inside`, `center` (default), or `outside`. Leave open paths centered. Stroke position changes where the outline falls without resizing the shape.

This rectangle has a two-unit dashed outline outside its edges.

```json
{
  "type": "rectangle",
  "viewBox": [0, 0, 48, 48],
  "width": 36,
  "height": 28,
  "strokePosition": "outside",
  "paint": {
    "fill": "#FFD166",
    "stroke": "#102040",
    "stroke-width": "2",
    "stroke-linejoin": "round",
    "stroke-linecap": "round",
    "stroke-dasharray": "6 4",
    "stroke-opacity": "0.8"
  }
}
```

- `stroke-dasharray` alternates dash and gap lengths in source units. Omit it or use `none` for a solid line.
- `stroke-linecap` sets the ends of open paths and dashes to `butt`, `round`, or `square`. For corners, set `stroke-linejoin` to `miter`, `round`, or `bevel`.
- `fill-opacity` and `stroke-opacity` multiply the corresponding color’s alpha. Layer opacity applies to the combined result.

SVG exports use a clip path or mask for aligned strokes. If the stroke reaches the final icon boundary, reduce the layer’s `scale` to leave room.

### Linked SVG Shapes

To create a separate SVG from a shape or group, choose [Use as Asset](editor.md#layer-and-group-assets) in Studio. To use an existing SVG file, reference it in `assets`. A `vector` layer selects a shape by its SVG ID. Set `element` to the ID without the leading `#`.

In this example, two layers share the `mark` asset. The dot changes color in Dark and disappears in Mono. Android’s full-color icon shows the dot at 80% opacity.

```json
{
  "$version": 1,
  "name": "Beacon",
  "variables": { "brand": "#315BDB", "highlight": "#FFD166" },
  "assets": {
    "mark": {
      "svg": "<svg viewBox='0 0 64 64'><circle id='dot' cx='32' cy='12' r='6'/><path id='body' d='M32 22L50 56H14Z'/></svg>"
    }
  },
  "background": { "fill": "$brand" },
  "layers": [
    {
      "type": "group",
      "name": "Logo",
      "layers": [
        {
          "id": "accent",
          "type": "vector",
          "asset": "mark",
          "element": "dot",
          "scale": 100,
          "fill": "$highlight"
        },
        { "type": "vector", "asset": "mark", "element": "body", "scale": 100, "fill": "#FFFFFF" }
      ]
    }
  ],
  "variants": {
    "dark": {
      "name": "Dark",
      "background": { "fill": "#171717" },
      "layers": { "accent": { "fill": "$brand" } }
    },
    "launcher": { "name": "Launcher", "layers": { "accent": { "opacity": 80 } } },
    "mono": { "name": "Mono", "type": "monochrome", "layers": { "accent": { "visible": false } } }
  },
  "targets": {
    "android": { "variant": "launcher", "monochrome": "mono" },
    "ios": { "dark": "dark" }
  }
}
```

The extracted shape keeps its coordinates, inherited paint, transforms, and referenced definitions. You can reorder SVG elements without breaking references. If you rename an SVG ID, update every matching `element`.

If shapes share opacity, masks, filters, or stylesheets, use an `image` layer for the complete SVG.

## Layers

Use ASCII letters, digits, hyphens, and underscores for asset keys and layer IDs. Give each referenced layer a unique `id`. Keep layer names unique, too. To rename a layer without breaking references, change only `name`.

| Type        | Required Artwork or Geometry                            |
| ----------- | ------------------------------------------------------- |
| `image`     | A complete image from `asset` or `src`.                 |
| `vector`    | An SVG `asset` and an `element` ID.                     |
| `rectangle` | `width` and `height`. Add `radius` for rounded corners. |
| `ellipse`   | `width` and `height`. Equal values produce a circle.    |
| `path`      | SVG path data in `d` within the source frame.           |
| `fill`      | A `fill` for a squircle.                                |
| `group`     | A nonempty `layers` array of artwork or nested folders. |

The recipe supports up to 64 layers and groups. To identify the main layer, set `foreground` to its ID. Use [Mono overrides](#monochrome-icons) to select artwork for Android themed icons.

### Groups and Shared Glass

Use a group to organize related layers. You can nest folders. Each parent needs at least one layer outside any single child folder.

For a single glass surface across touching paths, set `"sharedGlass": true` on the group. Studio sets this field when you adjust **Liquid Glass** on a folder.

The visible paths must use the same glass settings, normal blending, and SVG artwork without embedded stylesheets. When a folder and a nested folder both qualify, the outer folder takes priority. If the outer folder cannot share a surface, each eligible child folder still gets its own surface.

To apply opacity or blending to the combined result, use a composite group. Setting `composite` to `true` or specifying group-level `opacity` or `blendMode` enables compositing. Keep composite groups at the top level and put only individual layers inside them. Composite groups render each child’s glass separately and accept Mono visibility only on the group.

### Size and Position

Rectangles and ellipses start at the canvas center. Images keep their proportions. Without `scale`, the renderer uses the image’s natural size relative to the 1024-unit canvas.

For SVGs, the renderer reads `width` and `height` together or falls back to the `viewBox`. A 64 × 64 SVG starts at 6.25% of the canvas. Set `scale` to `100` to fit its longer side to the canvas. Studio sets a scale when importing artwork.

| Field       | Range                          | Effect                                                                                    |
| ----------- | ------------------------------ | ----------------------------------------------------------------------------------------- |
| `scale`     | 1–400                          | Length of the image’s longer side as a percentage of the canvas, including empty space.   |
| `x`, `y`    | −512–512                       | Offset from the center as a percentage of the canvas. Positive values move right or down. |
| `rotation`  | −360–360                       | Clockwise degrees around the center of the source frame, including transparent padding.   |
| `opacity`   | 0–100                          | Opacity as a percentage.                                                                  |
| `visible`   | Boolean                        | Shows or hides the layer.                                                                 |
| `blendMode` | See [schema](icon.schema.json) | Controls how the layer blends with the artwork below.                                     |

### Colors and Fills

Use `#RRGGBB` for opaque colors and `#RRGGBBAA` for colors with opacity. For example, `#05A48D80` is about 50% opaque. Studio writes fully transparent colors as `#00000000` and omits the alpha byte for opaque colors. Layer opacity multiplies color opacity.

Define named colors in `variables` with the same hex formats. Reference a color by prefixing its name with `$`, as in `"$brand"`.

| Goal                         | Setting                                                                     |
| ---------------------------- | --------------------------------------------------------------------------- |
| Solid background             | Set `background.fill` to a color or variable.                               |
| Two-color background         | Use an array such as `["#315BDB", "#21346A"]` for a top-to-bottom gradient. |
| Generated background         | Set `hue` from 0 to 360 with optional `tint` and `brightness` percentages.  |
| Image background             | Set `background.fill` to an asset reference such as `{ "asset": "plate" }`. |
| Original layer colors        | Omit `fill` or use `"original"`.                                            |
| Uniform layer color          | Set the layer’s `fill` to a color or variable.                              |
| Background or layer gradient | Use a [gradient object](#linear-gradients) with two to eight stops.         |

To edit individual SVG colors and strokes in Studio, choose **Source** in the layer’s **Fill** picker. The `styles` object stores colors and numeric stroke widths by field index, starting at zero. After editing the source SVG, check that the indexes still match.

### Linear Gradients

Use the same gradient object for a layer, the background, or a variant’s fill. This example runs from left to right and reaches the brand color at 35% of the width.

```json
{
  "$version": 1,
  "variables": { "brand": "#315BDB" },
  "background": {
    "fill": {
      "type": "gradient",
      "angle": 90,
      "stops": [
        { "offset": 0, "color": "#67D1FF" },
        { "offset": 0.35, "color": "$brand" },
        { "offset": 1, "color": "#21346A" }
      ]
    }
  },
  "assets": { "symbol": { "svg": "<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8' fill='white'/></svg>" } },
  "layers": [{ "type": "image", "asset": "symbol" }]
}
```

Angles follow CSS conventions. The default is 180° (down). Use 0° for up, 90° for right, or 270° for left. Add 180° to reverse the direction.

List stops in order of increasing `offset`, from 0 to 1. Give two adjacent stops the same offset for a sharp color change. Each `color` can be a hex value with optional alpha or a variable.

### Glass Effects

By default, layers use Liquid Glass with highlights, translucency, and shadows. The renderer leaves blur and refraction off. Set `effects.glass` to `false` for flat artwork or `true` for the default material.

Use an object to adjust individual effects. This example adds blur and refraction to a rounded rectangle and reduces its shadow.

```json
{
  "$version": 1,
  "background": { "fill": ["#315BDB", "#21346A"] },
  "layers": [
    {
      "type": "rectangle",
      "width": 512,
      "height": 512,
      "radius": 120,
      "fill": "#FFFFFF",
      "effects": { "glass": { "blur": 20, "refraction": 40, "shadow": 30 } }
    }
  ]
}
```

Set `specular` to `true`, `false`, `"inside"`, or `"outside"` to control highlights. Set `specularIntensity` between 0 and 100.

For `blur`, `translucency`, `refraction`, and `shadow`, use `true` for the default intensity or `false` to disable the effect. A number enables the effect and sets its intensity. Blur, translucency, and refraction accept 0–100. Shadow accepts 0–200.

## Named Variants

Default uses the top-level background and layers. Define each alternative under `variants` with a unique display `name`. Use its ID in target settings and custom exports.

Studio derives IDs from names when you open or rename a variant. For example, **Night Sky** becomes `night-sky`. Studio updates references in the recipe and adds a suffix such as `-2` if the ID is taken. The CLI uses the IDs in your file as written.

Every variant inherits directly from Default. Each entry in `variants.<id>.layers` uses a layer ID as its key. Omit a property to inherit future edits. Set a property explicitly to keep it independent, even when the values match.

This example keeps the full icon for PWA assets and exports a transparent orange symbol for the browser and a separate SVG.

```json
{
  "$version": 1,
  "background": { "fill": "#F6821F" },
  "assets": { "symbol": { "svg": "<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8'/></svg>" } },
  "layers": [{ "id": "logo", "type": "image", "asset": "symbol", "fill": "#FFFFFF" }],
  "variants": {
    "mark": {
      "name": "Mark",
      "background": { "fill": "#00000000" },
      "layers": { "logo": { "fill": "#F6821F", "effects": { "glass": false } } }
    }
  },
  "targets": { "web": { "variant": "mark" }, "pwa": {} },
  "output": { "exports": [{ "file": "art/logo.svg", "variant": "mark" }] }
}
```

Run `npm exec -- icon-studio preview icon.json --variant mark` to render the symbol. Transparency removes the plate and its mask. It preserves foreground effects unless you turn them off.

Outputs that support transparency preserve the background’s alpha. For outputs that require an opaque background, Studio draws the background over `background.fallback` before rendering the layers. A variant uses Default’s opaque background when you omit the fallback. If Default has transparency, Studio uses its fallback or white. You can use a variable such as `"$brand"` or a gradient for a custom fallback.

### Dark Icons

Assign a color variant to `targets.ios.dark` or `targets.macos.dark`. The layered Apple bundle keeps the design’s background. The iOS Dark PNG leaves the background to the system. Omit `dark` to skip the separate appearance.

### Monochrome Icons

Set `type` to `"monochrome"` and assign the ID to `targets.android.monochrome`. Android combines the visible shapes into a silhouette. The launcher supplies the colors.

Only visibility, scale, rotation, and X and Y offsets apply to monochrome layers. Hide an accent with `"layers": { "accent": { "visible": false } }`. For a composite group, set visibility on the group itself.

## Favicons

By default, the compiler renders PNG and ICO favicons from the composition. For vector artwork, it also generates an SVG with [filters that approximate glass](platforms.md#favicon-artwork). If the favicon includes raster artwork, the compiler omits the SVG and reports a warning.

For a simplified favicon, set `favicon` to `{ "asset": "small" }` or `{ "src": "favicon.svg" }`. Supply an SVG without embedded raster images. The compiler uses this artwork for Default. Selecting a named Web variant uses its composition instead.

## Output Directories

Set `output.dir` to choose the build root. It defaults to `.`, the directory containing `icon.json`. Relative paths in `output.dir` start there, just like artwork paths. Inline definitions without a recipe use the working directory.

For example, given `branding/icon.json`, setting `output.dir` to `dist` writes to `branding/dist/`. Use `../dist` to write to the project’s `dist/` directory. The CLI flag `--out dist` and the API option `icon.build({ dir: 'dist' })` both resolve from the caller’s working directory.

Use `output.targets` to choose where each platform writes its files. Use [`targets`](#target-overrides) at the top level to enable platforms or change their appearance.

```json
{
  "$version": 1,
  "assets": { "symbol": { "svg": "<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8' fill='white'/></svg>" } },
  "layers": [{ "type": "image", "asset": "symbol" }],
  "output": {
    "dir": "dist",
    "manifest": true,
    "targets": {
      "web": "public",
      "pwa": "public/icons",
      "android": "app/src/main/res"
    }
  }
}
```

This recipe builds all six targets and saves a report. iOS, Windows, and macOS keep their [default directories](platforms.md#platform-integration).

| Output            | Example Path                     |
| ----------------- | -------------------------------- |
| Web favicon       | `dist/public/favicon.ico`        |
| PWA icon          | `dist/public/icons/icon-512.png` |
| Android resources | `dist/app/src/main/res/`         |
| Build report      | `dist/build-manifest.json`       |

Use relative target directories with forward slashes. Use `.` for the build root. The build rejects parent traversal, conflicting filenames, and writes through symbolic links inside the root.

### Output Overrides

The recipe sets the defaults for your project. In Node, inline definitions override the recipe file. Options for a single build take precedence over both. Overriding one platform’s directory preserves the others.

| Recipe Setting       | CLI                             | [Node API](api.md#build-options)             |
| -------------------- | ------------------------------- | -------------------------------------------- |
| `output.dir`         | `--out-dir dist/site`           | `icon.build({ dir: 'dist/site' })`           |
| `output.targets.web` | Set in the recipe.              | `icon.build({ targets: { web: 'public' } })` |
| `output.manifest`    | `--manifest` or `--no-manifest` | `icon.build({ manifest: true })`             |

The [build report](cli.md#build-reports) stays in memory unless you enable `output.manifest` or request it for one build. [Studio exports](editor.md#build-and-export) use the ZIP root in place of `output.dir`.

### Repeated Builds

Disk builds track generated files in `.icon-studio-cache.json` under the build root. Keep this file between builds. The compiler uses it to replace generated files and remove obsolete ones, including a previously enabled report.

**Use a separate root for each output set you want to keep.** For example, a Web-only rebuild removes earlier Android files in the same root. A failed build preserves the previous output.

If the cache is missing or invalid, the compiler can refuse to overwrite existing files. Choose a fresh root with `--out-dir` or `icon.build({ dir })`. A saved report cannot restore file ownership.

## Custom Exports

List up to 16 standalone files in `output.exports`. Each entry needs a relative `file` ending in `.svg` or `.png`. Optional fields are `variant` and `size` in pixels (16–4096, default 1024).

Standalone files use the selected design without platform geometry. SVG requires vector artwork. Use PNG for raster layers. Set `"targets": {}` to build only standalone files.

## Target Overrides

Omit `targets` to build all six platforms. When you include `targets`, the compiler builds only the listed platforms. An empty entry such as `"web": {}` selects Default. Set `enabled` to `false` to keep settings without building that target.

| Target           | Assignments                                                           |
| ---------------- | --------------------------------------------------------------------- |
| `web`, `windows` | `variant`                                                             |
| `pwa`            | `standard`, `maskable`, `appleTouch`                                  |
| `android`        | `variant` for the launcher and optional `monochrome` for themed icons |
| `ios`, `macos`   | `variant` and optional `dark`                                         |

Use `shape` to choose `squircle`, `square` or `circle` for Web, standard PWA, Windows and ICNS. Transparent artwork has no outer mask. All platforms accept `foregroundScale` (0.1–2) and `padding` (0–45 percent).

Padding and scale multiply. For example, 10% padding leaves 80% of the canvas. A foreground scale of 0.5 then reduces the result to 40%.

Maskable PWA icons use a scale of 0.8 only when you omit both settings. Android applies the adaptive inset before your adjustments.

### PWA Manifest

Set `targets.pwa.manifest` to include a web app manifest alongside the PWA icons. For example, this recipe setting enables only the PWA target and generates a manifest with default settings.

```json
{
  "targets": {
    "pwa": { "manifest": true }
  }
}
```

| Value                                       | Result                                                                                                                 |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Omitted or `false`                          | Generate PWA icons and the Apple Touch link. Leave manifest management to the app.                                     |
| `true`                                      | Use the recipe name for both names, `/` for `start_url`, and `standalone` for `display`. An unnamed recipe uses `App`. |
| `"app.webmanifest"`                         | Read a JSON or webmanifest template relative to `icon.json`.                                                           |
| `{ "name": "Orbit", "start_url": "/app/" }` | Set manifest fields directly in the recipe.                                                                            |

Template and inline settings override the defaults. The compiler replaces the `icons` array with the generated standard and maskable icons and adds a manifest link to `head.html`. Keep the template separate from the generated `manifest.webmanifest`.

## Render Reuse

The compiler resolves artwork, variables, and overrides before rendering. It reuses renders with matching artwork, appearance, size, and enclosure. See `manifest.variants` in the Node build result for the SHA-256 keys.
