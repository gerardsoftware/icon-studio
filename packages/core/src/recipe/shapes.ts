import { computeAccurateBounds } from '@open-pencil/scene-graph/geometry';
import { parseSVGPathData } from '@open-pencil/scene-graph/parse-path';
import { Schema } from 'effect';

const Size = Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(16_384));
const Point = Schema.Tuple([Schema.Finite, Schema.Finite]);
// Only static presentation values can be rendered directly on a shape. References stay in an SVG asset.
const PaintColor = Schema.String.check(
  Schema.isPattern(
    /^(?:#(?:[\da-fA-F]{3,4}|[\da-fA-F]{6}|[\da-fA-F]{8})|[a-zA-Z]+|(?:rgba?|hsla?)\([\d.,+%/\s-]+\))$/u,
  ),
);
const Length = Schema.String.check(Schema.isPattern(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?(?:px|%)?$/u));
const DashArray = Schema.String.check(
  Schema.isPattern(
    /^(?:none|(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?(?:(?:\s*,\s*|\s+)(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?)*)$/u,
  ),
);
const Paint = Schema.Struct({
  fill: Schema.optionalKey(PaintColor),
  stroke: Schema.optionalKey(PaintColor),
  'stroke-width': Schema.optionalKey(Length),
  'clip-rule': Schema.optionalKey(Schema.Literals(['evenodd', 'nonzero'])),
  'fill-rule': Schema.optionalKey(Schema.Literals(['evenodd', 'nonzero'])),
  'stroke-linecap': Schema.optionalKey(Schema.Literals(['round', 'butt', 'square'])),
  'stroke-linejoin': Schema.optionalKey(Schema.Literals(['miter', 'round', 'bevel'])),
  'stroke-dasharray': Schema.optionalKey(DashArray),
  'stroke-miterlimit': Schema.optionalKey(Length),
  'fill-opacity': Schema.optionalKey(Length),
  'stroke-opacity': Schema.optionalKey(Length),
  opacity: Schema.optionalKey(Length),
}).annotate({ identifier: 'ShapePaint' });
export const ShapePaintKeys = Object.keys(Paint.fields);
const Frame = {
  viewBox: Schema.optionalKey(Schema.Tuple([Schema.Finite, Schema.Finite, Size, Size])),
  viewport: Schema.optionalKey(Schema.Tuple([Size, Size])),
  transform: Schema.optionalKey(
    Schema.String.check(
      Schema.isPattern(/^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([\dEe.,+\s-]+\)[\s,]*)+$/u),
    ),
  ),
  paint: Schema.optionalKey(Paint),
  strokePosition: Schema.optionalKey(Schema.Literals(['inside', 'center', 'outside'])),
};
const Box = { ...Frame, center: Schema.optionalKey(Point), width: Size, height: Size };
export const Shapes = [
  {
    type: Schema.Literal('rectangle'),
    ...Box,
    radius: Schema.optionalKey(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  },
  { type: Schema.Literal('ellipse'), ...Box },
  {
    type: Schema.Literal('path'),
    ...Frame,
    d: Schema.String.check(Schema.isPattern(/^\s*[Mm][\dMmLlHhVvCcSsQqTtAaZzEe.,+\s-]+$/u)),
  },
] as const;
export const ShapeSchema = Schema.Union([Schema.Struct(Shapes[0]), Schema.Struct(Shapes[1]), Schema.Struct(Shapes[2])]);
export type Shape = typeof ShapeSchema.Type;

/** Keep a common source frame for imported siblings, even when only one remains. */
export function shapeSvg(shape: Shape) {
  const box = shape.viewBox ?? [0, 0, 1024, 1024];
  const dimensions = shape.viewport ? ` width="${shape.viewport[0]}" height="${shape.viewport[1]}"` : '';
  const placement = shape.transform ? ` transform="${shape.transform}"` : '';
  // Use a stable order for the inspector's indexed color and stroke edits.
  const values = new Map(
    Object.entries({
      fill: '#FFFFFF',
      stroke: '#000000',
      'stroke-width': shape.paint?.stroke ? '1' : '0',
      ...shape.paint,
    }),
  );
  const position = shape.strokePosition ?? 'center';
  function paint(filter: (key: string) => boolean) {
    return ShapePaintKeys.flatMap((key) => {
      const value = values.get(key);
      if (value === undefined || !filter(key)) {
        return [];
      }
      if (position !== 'center' && key === 'stroke-width') {
        return [`data-icon-studio-width="${value}" stroke-width="${doubleStrokeWidth(value)}"`];
      }
      return [`${key}="${value}"`];
    }).join(' ');
  }
  const [cx, cy] = shape.type !== 'path' && shape.center ? shape.center : [box[0] + box[2] / 2, box[1] + box[3] / 2];
  // Transform an aligned stroke and its stencil together in the original shape's coordinates.
  const transform = position === 'center' ? placement : '';
  function geometry(attributes: string) {
    switch (shape.type) {
      case 'rectangle':
        return `<rect x="${cx - shape.width / 2}" y="${cy - shape.height / 2}" width="${shape.width}" height="${shape.height}" rx="${shape.radius ?? 0}"${transform} ${attributes}/>`;
      case 'ellipse':
        return `<ellipse cx="${cx}" cy="${cy}" rx="${shape.width / 2}" ry="${shape.height / 2}"${transform} ${attributes}/>`;
      case 'path':
        return `<path${transform} ${attributes} d="${shape.d}"/>`;
    }
  }
  const root = `<svg xmlns="http://www.w3.org/2000/svg"${dimensions} viewBox="${box.join(' ')}"`;
  if (position === 'center') {
    const dashes = shape.paint?.['stroke-dasharray'];
    const marker = dashes && dashes !== 'none' ? ' data-icon-studio="shape"' : '';
    return `${root}${marker}>\n  ${geometry(paint(() => true))}\n</svg>\n`;
  }

  // An aligned stroke paints one half of a double-width outline. Reuse the same geometry for
  // its stencil and the independently painted fill, then apply opacity to the whole result.
  const rule = shape.paint?.['fill-rule'] ?? 'nonzero';
  const outline = geometry(`id="outline" fill-rule="${rule}" clip-rule="${rule}"`);
  const reference = 'xlink:href="#outline"';
  const inside = position === 'inside';
  // The editor can resize a shape beyond its viewBox. Include room for the full outside weight.
  const path =
    !inside && shape.type === 'path' ? parseSVGPathData(shape.d, 'NONZERO', { includeOpenRegions: true }) : undefined;
  const { x, y, width, height } = path?.ok
    ? computeAccurateBounds(path.network)
    : shape.type === 'path'
      ? { x: box[0], y: box[1], width: box[2], height: box[3] }
      : { x: cx - shape.width / 2, y: cy - shape.height / 2, width: shape.width, height: shape.height };
  const padding = Math.max(100, box[2], box[3], Number.parseFloat(values.get('stroke-width') ?? '0'));
  const region = `x="${x - padding}" y="${y - padding}" width="${width + 2 * padding}" height="${height + 2 * padding}"`;
  const stencil = inside
    ? `<clipPath id="edge"><use ${reference}/></clipPath>`
    : `<mask id="edge" maskUnits="userSpaceOnUse" ${region}><rect ${region} data-icon-studio="stencil" fill="white"/><use ${reference}/></mask>`;
  const opacity = shape.paint?.opacity;
  const fill = paint((key) => key === 'fill' || key === 'fill-opacity');
  const stroke = paint((key) => key.startsWith('stroke'));
  return `${root} xmlns:xlink="http://www.w3.org/1999/xlink" data-icon-studio="shape">
  <defs>${outline}${stencil}</defs>
  <g${placement}${opacity === undefined ? '' : ` opacity="${opacity}"`}>
    <use ${reference} ${fill}/>
    <use ${reference} fill="none" ${stroke} ${inside ? 'clip-path' : 'mask'}="url(#edge)"/>
  </g>
</svg>
`;
}

/** Keep the author's units when converting between an aligned width and a centered SVG stroke. */
export function doubleStrokeWidth(value: string) {
  const units = value.match(/(?:px|%)$/u)?.[0] ?? '';
  return String(Number.parseFloat(value) * 2) + units;
}
