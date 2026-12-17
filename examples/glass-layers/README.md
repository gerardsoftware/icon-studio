# Glass Layers

Copy [icon.json](icon.json) into an empty folder in your project. The recipe embeds the background, droplet, gold accent, and simplified favicon.

## Build the Example

After [installing Icon Studio](../../README.md#installation), run these commands from the folder containing your copy.

```sh
npm exec -- icon-studio validate icon.json
npm exec -- icon-studio preview icon.json --contact-sheet --out preview.png
npm exec -- icon-studio build icon.json --manifest --out dist/glass-layers
```

Open `preview.png` to inspect the composition. Check `dist/glass-layers/build-manifest.json` for the generated files and integration steps.

## Platform Differences

| Target  | What to Check                                                                                    |
| ------- | ------------------------------------------------------------------------------------------------ |
| Web     | The custom favicon omits the accent and glass effects.                                           |
| PWA     | The 6% padding leaves the foreground at 88% scale. Check the maskable icons for clipping.        |
| Android | The `simple` and `monochrome` variants hide the accent. The launcher supplies the themed colors. |
| Windows | The background fills a square tile.                                                              |

Expect a warning about Android blur and refraction. The adaptive foreground renders separately, so it has no background to sample. Legacy launcher icons keep both effects.

## Favicon Comparison

1. Save a copy of `icon.json` as `composed.json`.
2. Remove the top-level `"favicon": { "asset": "favicon" },` line from the copy.
3. Build the Web target in a separate directory.

```sh
npm exec -- icon-studio build composed.json --targets web --out dist/glass-favicons
```

Compare `favicon.svg` and `favicon-16.png` in each build’s `web/` folder. The [generated SVG](../../docs/platforms.md#favicon-artwork) uses filters to approximate glass. The PNG uses the full renderer.
