// Preview the packaged bytes. Only launcher examples combine layers or add a mask.
import { AndroidDensities, decodeIcns, decodeIco, decodePng, encodePng, readPngSize } from '@icon-studio/core/browser';
import type { IconConfigV1, PackagedIcons, TargetName } from '@icon-studio/core/browser';
import { Effect } from 'effect';

import { composeAndroidViewport, getAndroidViewportSize, maskLauncherPreview } from '#engine/android-preview';
import { plannedTiles, platformLayout } from '#engine/platform-layout';
import type { PlatformImage, PlatformTile } from '#engine/protocol';

function png(path: string, bytes: Uint8Array, detail?: string): PlatformImage {
  const dimensions = readPngSize(bytes);
  if (!dimensions || dimensions.width !== dimensions.height) {
    throw new Error(`Invalid icon image in ${path}`);
  }
  return {
    path,
    size: dimensions.width,
    image: new Blob([bytes.slice()], { type: 'image/png' }),
    ...(detail && { detail }),
  };
}

export function customTiles(config: IconConfigV1, { files }: Pick<PackagedIcons, 'files'>): Array<PlatformTile> {
  const slots = plannedTiles('custom', config, null);
  return (config.output?.exports ?? []).map(({ file, size }, index) => {
    const bytes = files.get(file);
    const slot = slots[index];
    if (!bytes || !slot) {
      throw new Error('Missing export file ' + file);
    }
    const image = file.endsWith('.svg')
      ? { path: file, size: size ?? 1024, image: new Blob([bytes.slice()], { type: 'image/svg+xml' }) }
      : png(file, bytes);
    return { ...slot, images: [image] };
  });
}

export function platformTiles(target: TargetName, { files }: Pick<PackagedIcons, 'files'>): Array<PlatformTile> {
  function read(path: string) {
    const bytes = files.get(path);
    if (!bytes) {
      throw new Error(`Missing export file ${path}`);
    }
    return bytes;
  }
  function pngs(pattern: RegExp) {
    return [...files].flatMap(([path, bytes]) => (pattern.test(path) ? [png(path, bytes)] : []));
  }
  function container(path: string) {
    const bytes = read(path);
    const entries = path.endsWith('.icns') ? Effect.runSync(decodeIcns(bytes)) : Effect.runSync(decodeIco(bytes));
    return entries.map((entry) =>
      png(
        path,
        bytes.subarray(entry.offset, entry.offset + entry.byteLength),
        'type' in entry
          ? ['ic10', 'ic11', 'ic12', 'ic13', 'ic14'].includes(String(entry.type))
            ? '2×'
            : '1×'
          : undefined,
      ),
    );
  }

  const dark = 'ios/AppIcon.appiconset/icon-dark-1024.png';
  const mono = androidPath('xxxhdpi', '_monochrome');
  const layout = platformLayout(target, {
    vector: files.has('web/favicon.svg'),
    dark: files.has(dark),
    monochrome: files.has(mono),
  });
  const layers = (suffix: string) =>
    AndroidDensities.map(({ name }) => {
      const file = androidPath(name, suffix);
      return png(file, read(file));
    });

  function imagesFor(id: (typeof layout)[number]['id']): Array<PlatformImage> {
    switch (id) {
      case 'favicon-svg': {
        const path = 'web/favicon.svg';
        return [{ path, size: 32, image: new Blob([read(path).slice()], { type: 'image/svg+xml' }) }];
      }
      case 'favicon-png':
        return pngs(/^web\/favicon-\d+\.png$/);
      case 'favicon-ico':
        return container('web/favicon.ico');
      case 'standard':
        return pngs(/^web\/icon-\d+\.png$/);
      case 'maskable':
        return pngs(/^web\/maskable-\d+\.png$/);
      case 'touch':
        return pngs(/^web\/apple-touch-icon\.png$/);
      case 'windows':
        return container('windows/icon.ico');
      case 'macos':
        return container('macos/icon.icns');
      case 'ios':
        return pngs(/^ios\/AppIcon\.appiconset\/icon-\d.*\.png$/);
      case 'ios-dark':
        return [png(dark, read(dark))];
      case 'legacy':
        return layers('');
      case 'round':
        return layers('_round');
      case 'background':
        return layers('_background');
      case 'foreground':
        return layers('_foreground');
      case 'monochrome':
        return layers('_monochrome');
      case 'adaptive':
      case 'themed': {
        const foreground = decodePng(read(id === 'themed' ? mono : androidPath('xxxhdpi', '_foreground')));
        const background = id === 'adaptive' ? decodePng(read(androidPath('xxxhdpi', '_background'))).data : undefined;
        const viewport = getAndroidViewportSize(foreground.width);
        const rgba = composeAndroidViewport(foreground.data, foreground.width, viewport, background);
        maskLauncherPreview(rgba, viewport);
        return [png(`android-${id}-simulation.png`, encodePng(rgba, viewport, viewport))];
      }
    }
  }
  return layout.map((slot) => {
    const images = imagesFor(slot.id);
    if (!images.length) {
      throw new Error(`No images found for ${slot.label}`);
    }
    return { ...slot, images: images.toSorted((a, b) => b.size - a.size) };
  });
}

const androidPath = (density: string, suffix: string) => `android/res/mipmap-${density}/ic_launcher${suffix}.png`;
