import { decodeDataUrl, listSvgStyles, replaceSvgStyle, shapeSvg } from '@icon-studio/core/browser';
import type { ImageLayerSpec, Shape } from '@icon-studio/core/browser';
import type { FileContent, StudioState } from '#studio/state';

type Paint = NonNullable<Shape['paint']>;
type Choice = 'stroke-linecap' | 'stroke-linejoin' | 'fill-rule';
export type ShapeChange =
  | { [K in Choice]: { property: K; value: NonNullable<Paint[K]> } }[Choice]
  | { property: 'strokePosition'; value: NonNullable<Shape['strokePosition']> }
  | { property: 'stroke-dasharray'; value: ReadonlyArray<number> }
  | { property: 'fill-opacity' | 'stroke-opacity' | 'radius' | 'width' | 'height'; value: number };

/** Only edit artwork owned by the layer and reproducible from its shape and indexed styles. */
export function readEditableShape(layer: ImageLayerSpec, files: StudioState['files']) {
  const art = layer.artwork;
  if (!art?.shape || art.source !== undefined || art.element !== undefined || art.key !== undefined) {
    return;
  }
  const markup = readMarkup(layer.src, files);
  return markup !== undefined && restyle(shapeSvg(art.shape), markup) === markup ? art.shape : undefined;
}

export function changeShape(shape: Shape, change: ShapeChange): Shape {
  const { property, value } = change;
  if (typeof value === 'number' && !Number.isFinite(value)) {
    return shape;
  }
  switch (property) {
    case 'width':
    case 'height':
      return shape.type !== 'path' && value > 0 && value <= 16_384 ? { ...shape, [property]: value } : shape;
    case 'radius':
      return shape.type === 'rectangle' && value >= 0 ? { ...shape, radius: value } : shape;
    case 'strokePosition':
      return { ...shape, strokePosition: value };
    case 'stroke-dasharray':
      if (!value.every((n) => Number.isFinite(n) && n >= 0)) {
        return shape;
      }
      return { ...shape, paint: { ...shape.paint, [property]: value.length ? value.join(' ') : 'none' } };
    case 'fill-opacity':
    case 'stroke-opacity':
      return value >= 0 && value <= 100
        ? { ...shape, paint: { ...shape.paint, [property]: String(value / 100) } }
        : shape;
    default:
      return { ...shape, paint: { ...shape.paint, [property]: value } };
  }
}

/** Reapply current colors and stroke widths, including values bound to variables. */
export function writeShape(
  layer: ImageLayerSpec,
  shape: Shape,
  files: StudioState['files'],
): ImageLayerSpec | undefined {
  const src = restyle(shapeSvg(shape), readMarkup(layer.src, files));
  return src === undefined ? undefined : { ...layer, artwork: { ...layer.artwork, shape }, src };
}

/**
 * `base` with the indexed style values of `styled`, as the document stores a layer's color and stroke edits.
 * `undefined` when the two do not list the same styles.
 */
export function restyle(base: string, styled: string | undefined): string | undefined {
  if (styled === undefined) {
    return undefined;
  }
  const fields = listSvgStyles(base);
  const values = listSvgStyles(styled);
  if (fields.length !== values.length) {
    return undefined;
  }
  let text = base;
  for (const [i, field] of [...fields.entries()].toReversed()) {
    const value = values[i];
    if (!value || value.property !== field.property) {
      return undefined;
    }
    if (value.value === field.value && !field.implicit) {
      continue;
    }
    text = replaceSvgStyle(text, field, value.value);
  }
  return text;
}

/** The SVG markup of a layer's `src`: inline, a data URL or a project file. */
export function readMarkup(src: string | undefined, files: ReadonlyMap<string, FileContent>) {
  if (!src) {
    return undefined;
  }
  if (src.startsWith('data:image/svg')) {
    try {
      return new TextDecoder().decode(decodeDataUrl(src));
    } catch {
      return undefined;
    }
  }
  const content = src.trimStart().startsWith('<') ? src : files.get(src);
  return typeof content === 'string' ? content : undefined;
}
