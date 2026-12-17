import { backgroundAlpha } from '@icon-studio/core/browser';
import type { IconConfigV1, TargetName } from '@icon-studio/core/browser';

import type { PlatformTile, PreviewTarget } from '#engine/protocol';

export interface Assignment {
  readonly slot: 'variant' | 'standard' | 'maskable' | 'appleTouch' | 'dark' | 'monochrome';
  readonly label: string;
  /** Name of the output that needs an opaque background even if the assigned design is transparent. */
  readonly opaque?: string;
}

export const MainVariant: Assignment = { slot: 'variant', label: 'Variant' };
const Dark: Assignment = { slot: 'dark', label: 'Dark', opaque: 'The layered .icon' };

export const Assignments: Readonly<Record<TargetName, ReadonlyArray<Assignment>>> = {
  web: [MainVariant],
  pwa: [
    { slot: 'standard', label: 'Standard' },
    { slot: 'maskable', label: 'Maskable', opaque: 'The maskable icon' },
    { slot: 'appleTouch', label: 'Apple Touch', opaque: 'The Apple Touch icon' },
  ],
  android: [
    { ...MainVariant, opaque: 'The Android launcher icon' },
    { slot: 'monochrome', label: 'Monochrome' },
  ],
  ios: [{ ...MainVariant, opaque: 'The iOS icon' }, Dark],
  windows: [MainVariant],
  macos: [{ ...MainVariant, opaque: 'The layered .icon' }, Dark],
};

export function variantOptions(config: IconConfigV1, monochrome = false) {
  const options = monochrome ? [] : [{ value: 'default', label: 'Default' }];
  for (const [id, entry] of Object.entries(config.variants ?? {})) {
    if ((entry.type === 'monochrome') === monochrome) {
      options.push({ value: id, label: entry.name });
    }
  }
  return options;
}

export function transparentVariant(config: IconConfigV1, id = 'default') {
  return variantAlpha(config, id) !== 'opaque';
}

export function variantAlpha(config: IconConfigV1, id = 'default') {
  const design = config.variants?.[id]?.design ?? config;
  return design.assets?.background ? 'opaque' : backgroundAlpha(design.recipe.background);
}

/** Only show explicit choices in the export dialog. The usual case needs no extra line. */
export function assignmentLabels(config: IconConfigV1, target: PreviewTarget) {
  if (target === 'custom') {
    const names = config.output?.exports?.flatMap(({ variant }) => {
      const name = variant && config.variants?.[variant]?.name;
      return name ? [name] : [];
    });
    return [...new Set(names)];
  }
  return Assignments[target].flatMap(({ slot, label }) => {
    const id = config.targets?.[target]?.[slot];
    const name = id === 'default' && slot === 'dark' ? 'Default' : id && config.variants?.[id]?.name;
    if (!name) {
      return [];
    }
    return [slot === 'variant' || label === name ? name : label + ' · ' + name];
  });
}

/** Keep unrelated platform previews when an assignment or an individual variant changes. */
export function previewSettingsKey(config: IconConfigV1, target: PreviewTarget) {
  const settings = target === 'custom' ? config.output?.exports : config.targets?.[target];
  const ids =
    target === 'custom'
      ? config.output?.exports?.map(({ variant }) => variant)
      : Assignments[target].map(({ slot }) => config.targets?.[target]?.[slot]);
  const variants = [...new Set(ids)].flatMap((id) => (id && id !== 'default' ? [config.variants?.[id]] : []));
  return JSON.stringify([settings, variants]);
}

export function tileVariant(config: IconConfigV1, { group, id }: Pick<PlatformTile, 'group' | 'id'>) {
  if (group === 'custom') {
    return config.output?.exports?.[Number(id.slice('custom-'.length))]?.variant;
  }
  const target = config.targets?.[group];
  if (group === 'pwa') {
    return id === 'touch' ? target?.appleTouch : id === 'maskable' ? target?.maskable : target?.standard;
  }
  if (id === 'ios-dark') {
    return target?.dark;
  }
  if (id === 'monochrome' || id === 'themed') {
    return target?.monochrome;
  }
  return target?.variant;
}
