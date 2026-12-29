// Both Default resets and Dark inheritance copy individual properties between layers.
import { listSvgStyles, replaceSvgStyle } from '@icon-studio/core/browser';
import type { LayerSpec } from '@icon-studio/core/browser';
import { readMarkup, writeShape } from '#studio/shape';
import type { StudioState } from '#studio/state';

function fields(value: unknown) {
  return new Map<string, unknown>(value && typeof value === 'object' ? Object.entries(value) : []);
}

export function differences(base: unknown, dark: unknown, prefix = ''): Array<string> {
  if (base === dark) {
    return [];
  }
  const a = fields(base);
  const b = fields(dark);
  const keys = new Set([...a.keys(), ...b.keys()]);
  return [...keys].flatMap((key) => {
    const path = prefix + key;
    if (key === 'name' || key === 'type' || key === 'artwork' || key === 'id' || a.get(key) === b.get(key)) {
      return [];
    }
    if (
      key !== 'refraction' &&
      key !== 'fill' &&
      key !== 'layers' &&
      (typeof a.get(key) === 'object' || typeof b.get(key) === 'object')
    ) {
      return differences(a.get(key), b.get(key), path + '.');
    }
    return JSON.stringify(a.get(key)) === JSON.stringify(b.get(key)) ? [] : [path];
  });
}

function objectValue(value: unknown): object {
  return value && typeof value === 'object' ? value : {};
}

function overlay<T extends object>(base: T, dark: T, keys: ReadonlySet<string>, prefix = ''): T {
  const a = fields(base);
  const b = fields(dark);
  const result = { ...base };
  for (const name of new Set([...a.keys(), ...b.keys()])) {
    if (name === 'artwork' && keys.has('src')) {
      Reflect.set(result, name, b.get(name));
      continue;
    }
    if (name === 'name' || name === 'type' || name === 'id') {
      continue;
    }
    const path = prefix + name;
    if (keys.has(path)) {
      Reflect.set(result, name, b.get(name));
    } else if ([...keys].some((key) => key.startsWith(path + '.'))) {
      Reflect.set(result, name, overlay(objectValue(a.get(name)), objectValue(b.get(name)), keys, path + '.'));
    }
  }
  return result;
}

/** Apply individual SVG attributes to the current default geometry, preserving all other attributes. */
function mergeSvg(base: string, dark: string, keys: ReadonlySet<string>) {
  const previous = listSvgStyles(dark);
  let text = base;
  for (const [i, field] of [...listSvgStyles(base).entries()].toReversed()) {
    const value = previous[i];
    if (!keys.has('svg.' + i) || !value || value.property !== field.property) {
      continue;
    }
    text = replaceSvgStyle(text, field, value.value);
  }
  return text;
}

export function materialize(
  base: LayerSpec,
  dark: LayerSpec,
  keys: ReadonlySet<string>,
  state: StudioState,
): LayerSpec {
  if (!keys.size) {
    return base;
  }
  const merged = overlay(base, dark, keys);
  if (base.type === 'group' || dark.type === 'group' || merged.type === 'group') {
    return merged;
  }
  const shape = base.artwork?.shape;
  const original = dark.artwork?.shape;
  if (shape && original && shape.type === original.type && [...keys].some((key) => key.startsWith('shape.'))) {
    const restored = overlay(shape, original, keys, 'shape.');
    const paint =
      restored.paint && Object.values(restored.paint).some((value) => value !== undefined)
        ? restored.paint
        : original.paint;
    return writeShape(base, { ...restored, paint }, state.files) ?? base;
  }
  if (
    keys.has('fill') === false &&
    base.fill?.type === 'gradient' &&
    dark.fill?.type === 'gradient' &&
    [...keys].some((key) => key.startsWith('stop.'))
  ) {
    const stops = dark.fill.stops;
    return {
      ...merged,
      fill: {
        ...base.fill,
        stops: base.fill.stops.map((stop, i) =>
          keys.has('stop.' + i) && stops[i] ? { ...stop, color: stops[i].color } : stop,
        ),
      },
    };
  }
  if (!keys.has('src') && [...keys].some((key) => key.startsWith('svg.'))) {
    const src = readMarkup(base.src, state.files);
    const other = readMarkup(dark.src, state.files);
    if (src && other) {
      return { ...merged, src: mergeSvg(src, other, keys) };
    }
  }
  return merged;
}

export function changedProperties(state: StudioState, index: number) {
  const initial = state.initialLayers[index];
  const current = state.config.recipe.layers?.[index];
  const changed = new Set(differences(initial, current));
  if (!initial || !current || initial.type === 'group' || current.type === 'group') {
    return changed;
  }
  if (initial.artwork?.shape && current.artwork?.shape) {
    for (const key of differences(initial.artwork.shape, current.artwork.shape, 'shape.')) {
      changed.add(key);
    }
  }
  if (changed.has('src')) {
    const before = readMarkup(initial.src, state.files);
    const after = readMarkup(current.src, state.files);
    if (before && after) {
      const original = listSvgStyles(before);
      for (const [i, field] of listSvgStyles(after).entries()) {
        const previous = original[i];
        if (previous?.property === field.property && previous.value !== field.value) {
          changed.add('svg.' + i);
        }
      }
    }
  }
  if (initial.fill?.type === 'gradient' && current.fill?.type === 'gradient') {
    for (const [i, stop] of current.fill.stops.entries()) {
      const original = initial.fill.stops[i];
      if (original && original.color !== stop.color) {
        changed.add('stop.' + i);
      }
    }
  }
  return changed;
}
