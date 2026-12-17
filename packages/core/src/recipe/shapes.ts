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
const Paint = Schema.Struct({
  fill: Schema.optionalKey(PaintColor),
  stroke: Schema.optionalKey(PaintColor),
  'stroke-width': Schema.optionalKey(Length),
  'clip-rule': Schema.optionalKey(Schema.Literals(['evenodd', 'nonzero'])),
  'fill-rule': Schema.optionalKey(Schema.Literals(['evenodd', 'nonzero'])),
  'stroke-linecap': Schema.optionalKey(Schema.Literals(['round', 'butt', 'square'])),
  'stroke-linejoin': Schema.optionalKey(Schema.Literals(['miter', 'round', 'bevel'])),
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
  const transform = shape.transform ? ` transform="${shape.transform}"` : '';
  // Use a stable order for the inspector's indexed color and stroke edits.
  const values = new Map(
    Object.entries({
      fill: '#FFFFFF',
      stroke: '#000000',
      'stroke-width': shape.paint?.stroke ? '1' : '0',
      ...shape.paint,
    }),
  );
  const paint = ShapePaintKeys.flatMap((key) => {
    const value = values.get(key);
    return value === undefined ? [] : [`${key}="${value}"`];
  }).join(' ');
  const [cx, cy] = shape.type !== 'path' && shape.center ? shape.center : [box[0] + box[2] / 2, box[1] + box[3] / 2];
  let body: string;
  switch (shape.type) {
    case 'rectangle':
      body = `<rect x="${cx - shape.width / 2}" y="${cy - shape.height / 2}" width="${shape.width}" height="${shape.height}" rx="${shape.radius ?? 0}"${transform} ${paint}/>`;
      break;
    case 'ellipse':
      body = `<ellipse cx="${cx}" cy="${cy}" rx="${shape.width / 2}" ry="${shape.height / 2}"${transform} ${paint}/>`;
      break;
    case 'path':
      body = `<path${transform} ${paint} d="${shape.d}"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg"${dimensions} viewBox="${box.join(' ')}">\n  ${body}\n</svg>\n`;
}
