# Platform Integration

Choose the targets your app needs. After [installing the CLI](../README.md#installation), run this example from your project root.

```sh
npm exec -- icon-studio build branding/icon.json --targets web,pwa,android --out dist/site-and-android
```

Omit `--targets` to build every enabled target. Paths below use the [default output directories](configuration.md#output-directories). This example uses `dist/site-and-android/`. The default build root is the directory containing `icon.json`.

Use a separate output directory for each build you want to keep. See [Repeated Builds](configuration.md#repeated-builds) for details.

| Target              | Output             | Use                             |
| ------------------- | ------------------ | ------------------------------- |
| [Web](#web-and-pwa) | `web/`             | Browser favicons                |
| [PWA](#web-and-pwa) | `web/`             | App icons and optional manifest |
| [Android](#android) | `android/res/`     | Launcher resources              |
| [iOS](#ios)         | `ios/`             | Layered icon or asset catalog   |
| [Windows](#windows) | `windows/icon.ico` | Application or installer icon   |
| [macOS](#macos)     | `macos/`           | Layered icon or ICNS file       |

## Build Manifest

The CLI prints integration steps after every successful build. With [`--json`](cli.md#json-output), use `files` to locate the generated assets and `integration` for setup instructions.

For input hashes, renderer details, and Apple compatibility, add [`--manifest`](cli.md#build-reports) to save `build-manifest.json`. The [Node API](api.md#build-result) always provides this report as `result.manifest`.

## Web and PWA

Use `--targets web` for browser favicons or `--targets pwa` for installable app icons. To keep both sets in `web/`, use `--targets web,pwa`.

| File                                   | Target | Contents                                                      |
| -------------------------------------- | ------ | ------------------------------------------------------------- |
| `favicon.svg`                          | `web`  | Vector artwork, when available.                               |
| `favicon-16.png`, `favicon-32.png`     | `web`  | PNG favicons at 16 and 32 px.                                 |
| `favicon.ico`                          | `web`  | ICO entries at 16, 32, and 48 px.                             |
| `icon-192.png`, `icon-512.png`         | `pwa`  | Standard icons with transparency preserved and purpose `any`. |
| `maskable-192.png`, `maskable-512.png` | `pwa`  | Opaque, full-bleed icons with purpose `maskable`.             |
| `apple-touch-icon.png`                 | `pwa`  | Opaque 180 px icon.                                           |
| `manifest.webmanifest`                 | `pwa`  | Optional web app manifest with standard and maskable icons.   |
| `head.html`                            | Either | HTML links for the selected targets.                          |

### Site Setup

1. Copy the images from `web/` to your site root.
2. If you enabled [manifest generation](configuration.md#pwa-manifest), copy `manifest.webmanifest` alongside the icons. Otherwise, add the standard and maskable icons to your existing manifest.
3. Copy the links from `web/head.html` into your page’s `<head>`.

By default, the HTML links assume the images and manifest are at the site root. With separate output directories, serve the folder containing `head.html` at the site root and place `manifest.webmanifest` beside the PWA icons. For example, with `web: "public"` and `pwa: "public/icons"`, the generated links use `/icons/manifest.webmanifest` and `/icons/apple-touch-icon.png`.

If you deploy these files elsewhere, adjust the HTML links and each icon’s `src` relative to the manifest URL.

### Favicon Artwork

Check **Build → Web** to compare the exported formats. PNG and ICO favicons use the full renderer by default. If the composition includes visible raster images, the compiler skips `favicon.svg` and reports a warning.

The generated SVG keeps paths editable. Filters and masks approximate highlights, shadows, translucency, background blur, and refraction. Each glass layer samples the background and lower artwork without repeating earlier blur or refraction. Overlapping glass can therefore look different in the PNG.

To replace raster artwork or simplify details at 16 px, provide a vector-only SVG. Set [`favicon`](configuration.md#favicons) or upload the SVG under **Build → Web → Favicon**. The compiler copies this SVG and uses it to generate every favicon size.

### Maskable Icons

Keep essential artwork inside a centered circle with a radius of 40% of the canvas width. Check corners and off-center details in **Build → PWA**.

Maskable icons use a foreground scale of 0.8 by default. Setting either `targets.pwa.padding` or `targets.pwa.foregroundScale` replaces that default for maskable icons and affects all PWA images. For example, 5% padding alone scales the foreground to 90%, making it larger than the maskable default.

## Android

Merge the contents of `android/res/` into your app’s `app/src/main/res/`. Set these attributes on the existing `<application>` element in `AndroidManifest.xml`.

```xml
android:icon="@mipmap/ic_launcher"
android:roundIcon="@mipmap/ic_launcher_round"
```

### Launcher Resources

| Path Under `android/res/`                     | Purpose                             |
| --------------------------------------------- | ----------------------------------- |
| `mipmap-anydpi-v26/ic_launcher.xml`           | Adaptive icon definition            |
| `mipmap-anydpi-v26/ic_launcher_round.xml`     | Adaptive definition for `roundIcon` |
| `mipmap-<density>/ic_launcher_background.png` | Opaque background                   |
| `mipmap-<density>/ic_launcher_foreground.png` | Artwork on a transparent canvas     |
| `mipmap-<density>/ic_launcher_monochrome.png` | Optional themed silhouette          |
| `mipmap-<density>/ic_launcher.png`            | Legacy square icon                  |
| `mipmap-<density>/ic_launcher_round.png`      | Legacy round icon                   |

| Density | Adaptive Layer | Legacy Icon |
| ------- | -------------- | ----------- |
| mdpi    | 108 px         | 48 px       |
| hdpi    | 162 px         | 72 px       |
| xhdpi   | 216 px         | 96 px       |
| xxhdpi  | 324 px         | 144 px      |
| xxxhdpi | 432 px         | 192 px      |

### Adaptive Icons

The launcher masks the icon. To allow for the central 66 dp safe zone, the compiler scales the foreground and silhouette by 66/108. Android scale and padding apply after this inset.

Check the launcher simulations in **Build → Android** for clipping. If details disappear, reduce **Scale** or increase **Padding**. Both settings also affect legacy icons.

The foreground renders separately from the background. The compiler disables background blur and refraction for that layer because it has no background to sample.

### Themed Icons

Choose a [monochrome variant](configuration.md#monochrome-icons) under **Build → Android → Monochrome**. The launcher supplies the colors.

If all Mono layers are hidden, the compiler omits the monochrome PNGs and their XML references. The color icons remain available. Show at least one Mono layer or [supply a separate silhouette](configuration.md#monochrome-icons).

## iOS

Choose one primary icon source for the target.

| Path                      | When to Use It                                                             |
| ------------------------- | -------------------------------------------------------------------------- |
| `ios/AppIcon.icon/`       | Use the layered bundle to keep materials and the authored Dark background. |
| `ios/AppIcon.appiconset/` | Use the asset catalog for a PNG workflow or an older Xcode version.        |

### Layered Bundle

Check `appleIconCompatibility.xcode` in the [build manifest](#build-manifest) for the strictest requirement across the exported Apple bundles. The compiler reports `xcode-26+` for basic bundles and `xcode-27+` for refraction or an explicit specular location.

1. Add the entire `AppIcon.icon` bundle to your Xcode target.
2. Set the App Icon name to `AppIcon`.
3. Build the target in your Xcode version to verify compatibility.

### Asset Catalog

Add `AppIcon.appiconset` to your asset catalog, including `Contents.json`. Set the App Icon name to `AppIcon`.

By default, the catalog includes 17 opaque, unmasked PNGs. With a [Dark design](configuration.md#dark-icons), the catalog contains only two 1024 px PNGs. The Dark PNG preserves transparency so iOS can supply the background.

## Windows

Use `windows/icon.ico` as the application or installer icon. It contains 16, 24, 32, 48, 64, 128, and 256 px entries.

The default enclosure is a squircle. Set `targets.windows.shape` to `"square"` for a full tile. Assign a transparent variant for bare artwork.

## macOS

For a layered icon, follow the [Xcode steps](#layered-bundle) with `macos/AppIcon.icon/`.

For Electron, Tauri, or older Xcode versions, use `macos/icon.icns`. It contains the flattened Default design at 1× and 2× resolutions, spanning 16 to 1024 px.

The ICNS artwork occupies 824 of 1024 canvas units, leaving room for the drop shadow.
