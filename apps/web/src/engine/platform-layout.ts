import { AllTargets, DefaultDirectories } from '@icon-studio/core/browser';
import type { IconConfigV1, TargetName, ValidationReport } from '@icon-studio/core/browser';
import type { PlatformTile, PreviewTarget } from '#engine/protocol';

interface Artwork {
  readonly vector: boolean;
  readonly dark: boolean;
  readonly monochrome: boolean;
}

/** Remap labels without rerendering images or losing the selected size when an output path changes. */
export function previewPath(tile: PlatformTile, path: string, directory: string | undefined) {
  if (!path || tile.group === 'custom' || tile.simulation || directory === undefined) {
    return path;
  }
  const relative = path.slice(DefaultDirectories[tile.group].length + 1);
  return directory ? directory + '/' + relative : relative;
}

export function plannedTiles(
  target: PreviewTarget,
  config: IconConfigV1,
  report: ValidationReport | null,
): Array<Omit<PlatformTile, 'images'>> {
  if (target === 'custom') {
    return (config.output?.exports ?? []).map(({ file }, index) => ({
      id: 'custom-' + index,
      group: target,
      label: file.endsWith('.svg') ? 'SVG' : 'PNG',
    }));
  }
  return platformLayout(target, {
    vector: report?.favicon.vector ?? true,
    dark: Boolean(config.targets?.ios?.dark),
    monochrome: Boolean(config.targets?.android?.monochrome),
  });
}

/** Reserve the same cards before packaging that the worker fills from exported files. */
export function platformLayout(target: TargetName, art: Artwork) {
  function card<const Id extends string>(id: Id, label: string, note?: string, simulation = false) {
    return { id, group: target, label, ...(note && { note }), ...(simulation && { simulation }) };
  }

  switch (target) {
    case 'web':
      return [
        ...(art.vector ? [card('favicon-svg', 'SVG')] : []),
        card('favicon-png', 'PNG', art.vector ? undefined : 'Raster artwork has no SVG export.'),
        card('favicon-ico', 'ICO'),
      ];
    case 'pwa':
      return [card('standard', 'Standard'), card('maskable', 'Maskable'), card('touch', 'Apple Touch')];
    case 'windows':
      return [card('windows', 'ICO')];
    case 'macos':
      return [card('macos', 'ICNS')];
    case 'ios':
      return [card('ios', 'Default'), ...(art.dark ? [card('ios-dark', 'Dark', 'iOS supplies the background.')] : [])];
    case 'android':
      return [
        card('legacy', 'Legacy'),
        card('round', 'Round'),
        card('background', 'Background'),
        card('foreground', 'Foreground', 'Adaptive layers omit background blur and refraction.'),
        ...(art.monochrome ? [card('monochrome', 'Monochrome')] : []),
        card('adaptive', 'Adaptive', 'Launcher simulation with a sample mask.', true),
        ...(art.monochrome ? [card('themed', 'Themed', 'Launcher simulation with sample colors.', true)] : []),
      ];
  }
}

export function groupPlatformTiles<T extends Pick<PlatformTile, 'group'>>(tiles: ReadonlyArray<T>) {
  const groups = Object.groupBy(tiles, (tile) => tile.group);
  const order: ReadonlyArray<PreviewTarget> = [...AllTargets, 'custom'];
  return order.flatMap((target) => {
    const cards = groups[target];
    return cards ? [{ target, cards }] : [];
  });
}
