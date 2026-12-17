import { Option, Schema } from 'effect';

import { ShapePaintKeys, ShapeSchema } from './shapes.ts';
import type { XmlElement } from './svg.ts';

const decodeShape = Schema.decodeUnknownOption(ShapeSchema);
const Geometry = new Set([
  'd',
  'x',
  'y',
  'cx',
  'cy',
  'rx',
  'ry',
  'r',
  'width',
  'height',
  'x1',
  'y1',
  'x2',
  'y2',
  'points',
]);
const Frame = new Set(['viewBox', 'width', 'height', 'version', 'baseProfile']);
const NumberValue = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?:px)?$/u;
function length(value: string | undefined) {
  if (value === undefined) {
    return 0;
  }
  return NumberValue.test(value.trim()) ? Number.parseFloat(value) : Number.NaN;
}

function geometry(node: XmlElement) {
  const attrs = new Map(node.attributes);
  const n = (key: string) => length(attrs.get(key));
  switch (node.name) {
    case 'circle':
    case 'ellipse': {
      const rx = n(node.name === 'circle' ? 'r' : 'rx');
      const ry = n(node.name === 'circle' ? 'r' : 'ry');
      return { type: 'ellipse', width: 2 * rx, height: 2 * ry, center: [n('cx'), n('cy')] };
    }
    case 'rect': {
      const width = n('width');
      const height = n('height');
      if (attrs.has('rx') && attrs.has('ry') && n('rx') !== n('ry')) {
        return;
      }
      const radius = attrs.has('rx') ? n('rx') : n('ry');
      return {
        type: 'rectangle',
        width,
        height,
        center: [n('x') + width / 2, n('y') + height / 2],
        ...(radius !== 0 && { radius }),
      };
    }
    case 'path':
      return { type: 'path', d: attrs.get('d') };
    case 'line':
      return { type: 'path', d: `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}` };
    case 'polygon':
    case 'polyline': {
      const points = attrs
        .get('points')
        ?.trim()
        .split(/[\s,]+/u)
        .map(Number);
      if (!points || points.length < 4 || points.length % 2 || !points.every(Number.isFinite)) {
        return;
      }
      return { type: 'path', d: 'M' + points.join(' ') + (node.name === 'polygon' ? 'Z' : '') };
    }
    default:
      return;
  }
}

// Reject declarations we cannot express exactly. The caller keeps an isolated SVG in that case.
function paintValue(paint: Record<string, string>, key: string, value: string) {
  if (!ShapePaintKeys.includes(key)) {
    return false;
  }
  if (value !== 'inherit') {
    paint[key] = value;
  }
  return true;
}

/** Preserve SVG coordinates and the full transform chain without rewriting path commands. */
export function nativeShape(node: XmlElement) {
  const shape = geometry(node);
  if (!shape) {
    return;
  }
  const chain: Array<XmlElement> = [];
  for (let current: XmlElement | undefined = node; current; current = current.parent) {
    chain.unshift(current);
  }
  const root = new Map(chain[0]?.attributes);
  const viewBox = root
    .get('viewBox')
    ?.trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (!viewBox) {
    return;
  }
  const width = length(root.get('width'));
  const height = length(root.get('height'));
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    return;
  }
  const paint: Record<string, string> = {};
  const transforms: Array<string> = [];
  let opacity = 1;
  for (const element of chain) {
    const local: Record<string, string> = {};
    for (const [key, raw] of element.attributes) {
      const value = raw.trim();
      if (
        /^(?:id$|class$|role$|xmlns(?:$|:)|aria-|data-|inkscape:label$)/u.test(key) ||
        (element === node && Geometry.has(key)) ||
        (element.name === 'svg' && Frame.has(key)) ||
        key === 'style'
      ) {
        continue;
      }
      if (key === 'transform' && element.name !== 'svg') {
        transforms.push(value);
      } else if (!paintValue(local, key, value)) {
        return;
      }
    }
    const style = element.attributes.find(([name]) => name === 'style')?.[1];
    for (const declaration of style?.split(';') ?? []) {
      if (declaration.trim()) {
        const colon = declaration.indexOf(':');
        if (
          colon === -1 ||
          !paintValue(local, declaration.slice(0, colon).trim().toLowerCase(), declaration.slice(colon + 1).trim())
        ) {
          return;
        }
      }
    }
    if (local.opacity !== undefined) {
      const alpha = local.opacity.endsWith('%') ? Number(local.opacity.slice(0, -1)) / 100 : Number(local.opacity);
      if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
        return;
      }
      opacity *= alpha;
      delete local.opacity;
    }
    Object.assign(paint, local);
  }
  if (opacity !== 1) {
    paint.opacity = String(opacity);
  }
  paint.fill ??= '#000000';
  if (!paint.stroke || paint.stroke === 'none') {
    delete paint.stroke;
    delete paint['stroke-width'];
  }
  return Option.getOrUndefined(
    decodeShape({
      ...shape,
      paint,
      ...(viewBox.join(' ') !== '0 0 1024 1024' && { viewBox }),
      ...(width && height && (width !== viewBox[2] || height !== viewBox[3]) && { viewport: [width, height] }),
      ...(transforms.length && { transform: transforms.join(' ') }),
    }),
  );
}
