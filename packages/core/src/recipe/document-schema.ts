import { Schema } from 'effect';
import {
  ManifestTemplate,
  Shapes as EnclosureShapes,
  BlendModes,
  GlassSchema,
  LayoutSchema,
  MaxLayers,
  IconOutputSchema,
  TargetOverrideSchema,
} from './schema.ts';
import { ShapeSchema, Shapes } from './shapes.ts';

const optional = Schema.optionalKey;
const Text = Schema.String.check(Schema.isMinLength(1));
const Id = Text.check(Schema.isPattern(/^[a-zA-Z0-9_-]+$/u)).annotate({ identifier: 'Id' });
const Hex = Schema.String.check(Schema.isPattern(/^#[\da-fA-F]{6}(?:[\da-fA-F]{2})?$/u)).annotate({
  identifier: 'Hex',
});
const Color = Schema.Union([Hex, Schema.String.check(Schema.isPattern(/^\$.+$/u))]).annotate({ identifier: 'Color' });
const Percent = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 })).annotate({ identifier: 'Percent' });
const Stop = Schema.Struct({
  offset: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  color: Color,
}).annotate({ identifier: 'Stop' });
const Gradient = Schema.Struct({
  type: Schema.Literal('gradient'),
  angle: optional(Schema.Number),
  stops: Schema.Array(Stop).check(Schema.isMinLength(2), Schema.isMaxLength(8)),
}).annotate({ identifier: 'Gradient' });
const Paint = Schema.Union([Color, Gradient, Schema.Literals(['none', 'original'])]).annotate({ identifier: 'Paint' });
const Plate = Schema.Union([
  Color,
  Schema.Tuple([Color, Color]),
  Gradient,
  Schema.Struct({ asset: Id }),
  Schema.Struct({ hue: Schema.Number, tint: optional(Percent), brightness: optional(Percent) }),
]).annotate({ identifier: 'Plate' });
const Surface = {
  fill: Schema.Union([Plate, Schema.Literal('transparent')]),
  fallback: optional(Plate),
};
const Background = Schema.Struct(Surface);
const Asset = Schema.Union([Schema.Struct({ svg: Text }), Schema.Struct({ src: Text })]);
const Glass = Schema.Struct({
  ...GlassSchema.fields,
  blur: optional(Schema.Union([Percent, Schema.Boolean, GlassSchema.fields.blur])),
  translucency: optional(Schema.Union([Percent, Schema.Boolean, GlassSchema.fields.translucency])),
  shadow: optional(
    Schema.Union([
      Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 200 })),
      Schema.Boolean,
      GlassSchema.fields.shadow,
    ]),
  ),
  refraction: optional(Schema.Union([Schema.Boolean, Percent, GlassSchema.fields.refraction])),
}).annotate({ identifier: 'Glass' });
const Effects = Schema.Struct({ glass: Schema.Union([Schema.Boolean, Glass]) }).annotate({ identifier: 'Effects' });
const Identity = { id: optional(Id), name: optional(Text) };
const Mono = { visible: optional(Schema.Boolean), ...LayoutSchema.fields };
const Properties = {
  ...Mono,
  opacity: optional(Percent),
  blendMode: optional(Schema.Literals(BlendModes)),
  fill: optional(Paint),
  effects: optional(Effects),
  styles: optional(Schema.Record(Schema.String, Schema.Union([Color, Schema.Number]))),
};
const VariantLayer = Schema.Struct({
  ...Properties,
  asset: optional(Id),
  element: optional(Text),
  shape: optional(ShapeSchema),
  stops: optional(Schema.Record(Schema.String, Color)),
}).annotate({ identifier: 'VariantLayer' });
const Common = { ...Identity, ...Properties };
const Source = Schema.Union([Schema.Struct({ asset: Id }), Schema.Struct({ src: Text })]).annotate({
  identifier: 'Source',
});
const Layer = Schema.Union([
  Schema.Struct({ ...Common, type: Schema.Literal('image'), asset: Id }),
  Schema.Struct({ ...Common, type: Schema.Literal('image'), src: Text }),
  Schema.Struct({ ...Common, type: Schema.Literal('vector'), asset: Id, element: Text }),
  Schema.Struct({ ...Common, ...Shapes[0] }),
  Schema.Struct({ ...Common, ...Shapes[1] }),
  Schema.Struct({ ...Common, ...Shapes[2] }),
  Schema.Struct({ ...Common, type: Schema.Literal('fill'), fill: Paint }),
]).annotate({ identifier: 'Layer' });
const GroupFields = Schema.Struct({
  ...Identity,
  type: Schema.Literal('group'),
  composite: optional(Schema.Boolean),
  sharedGlass: optional(Schema.Boolean),
  visible: optional(Schema.Boolean),
  opacity: optional(Percent),
  blendMode: optional(Schema.Literals(BlendModes)),
});
export type DocumentGroup = typeof GroupFields.Type & {
  readonly layers: ReadonlyArray<DocumentLayer | DocumentGroup>;
};
const Group = Schema.Struct({
  ...GroupFields.fields,
  layers: Schema.Array(Schema.Union([Layer, Schema.suspend((): Schema.Codec<DocumentGroup> => Group)])).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MaxLayers),
  ),
}).annotate({ identifier: 'Group' });
const Variant = Schema.Union([
  Schema.Struct({ name: Text, background: optional(Background), layers: optional(Schema.Record(Id, VariantLayer)) }),
  Schema.Struct({
    name: Text,
    type: Schema.Literal('monochrome'),
    layers: optional(Schema.Record(Id, Schema.Struct(Mono))),
  }),
]).annotate({ identifier: 'Variant' });
const { enabled, foregroundScale, padding } = TargetOverrideSchema.fields;
const Geometry = { enabled, foregroundScale, padding };
const Selection = { ...Geometry, variant: optional(Id) };
const Shape = optional(Schema.Literals(EnclosureShapes));
const Target = Schema.Struct({ ...Selection, shape: Shape }).annotate({ identifier: 'Target' });
export const IconDocumentVersion = 1;
export const IconDocumentSchema = Schema.Struct({
  $schema: optional(
    Text.check(Schema.isPattern(/\S/u)).annotate({
      description: 'Path or URL of the JSON Schema for editor completion.',
    }),
  ),
  $version: Schema.Literal(IconDocumentVersion),
  output: optional(IconOutputSchema),
  name: optional(Text),
  variables: optional(Schema.Record(Text, Hex)),
  assets: optional(Schema.Record(Id, Asset)),
  background: optional(Background),
  layers: Schema.Array(Schema.Union([Group, Layer])).check(Schema.isMaxLength(MaxLayers)),
  variants: optional(Schema.Record(Id, Variant)),
  favicon: optional(Source),
  foreground: optional(Id),
  targets: optional(
    Schema.Struct({
      web: optional(Target),
      pwa: optional(
        Schema.Struct({
          ...Geometry,
          shape: Shape,
          standard: optional(Id),
          maskable: optional(Id),
          appleTouch: optional(Id),
          manifest: optional(ManifestTemplate),
        }),
      ),
      android: optional(Schema.Struct({ ...Selection, monochrome: optional(Id) })),
      ios: optional(Schema.Struct({ ...Selection, dark: optional(Id) })),
      windows: optional(Target),
      macos: optional(Schema.Struct({ ...Target.fields, dark: optional(Id) })),
    }),
  ),
});
export type IconDocument = typeof IconDocumentSchema.Type;
export type DocumentLayer = typeof Layer.Type;
export type VariantLayerPatch = typeof VariantLayer.Type;
export type DocumentVariant = typeof Variant.Type;
export type DocumentGlass = typeof Glass.Type;
export type PlateFill = typeof Plate.Type;

// Optional fields must be absent at both schema boundaries. Copy only objects and arrays,
// without serializing large artwork strings or mutating the editor's state.
export function omitUndefined<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const result = Array.isArray(value) ? Object.assign([], value) : { ...value };
  for (const key in value) {
    if (value[key] === undefined) {
      delete result[key];
    } else {
      result[key] = omitUndefined(value[key]);
    }
  }
  return result;
}
