import { Effect, Schema, SchemaIssue } from 'effect';

import { ShapeSchema } from './shapes.ts';
import { RecipeError } from '#errors';
import type { ValidationIssue } from '#errors';

// Based on Liquid Composer 2.1.0 (`src/agent/recipe.ts`). Icon Studio also supports
// gradient objects on the background and editing metadata on the layers.

export const MaxLayers = 64;
export const MaxOutputs = 16;
export const Appearances = ['default', 'dark', 'clear', 'clearDark'] as const;
export const BlendModes = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
  'plus-lighter',
] as const;

/**
 * Advanced glass parameters and their defaults, copied from the Liquid Composer 2.1.0 engine.
 * Liquid Composer rejects any other `liquidGlass.effects` key.
 */
export const GlassEffectDefaults = {
  domeIntensity: 0,
  domeRadius: 80,
  innerRimWidth: 1.4,
  innerRimLitAlpha: 65,
  innerRimShadowAlpha: 28,
  innerShadowWidth: 1.6,
  innerShadowAlpha: 18,
  outerBorderWidth: 0.16,
  outerBorderAlpha: 35,
  specularEdge: 20,
  rimIntensity: 26,
  bottomHighlight: 35,
  envReflection: 0,
  innerGlow: 20,
  ambientRim: 30,
  aoDarken: 72,
  frostiness: 0,
  edgeDarken: 15,
  bevel: 1.25,
  refraction: 50,
  keyHighlight: 100,
  fillHighlight: 100,
  darklight: 100,
} as const;

export const GlassEffectKeys = [
  'domeIntensity',
  'domeRadius',
  'innerRimWidth',
  'innerRimLitAlpha',
  'innerRimShadowAlpha',
  'innerShadowWidth',
  'innerShadowAlpha',
  'outerBorderWidth',
  'outerBorderAlpha',
  'specularEdge',
  'rimIntensity',
  'bottomHighlight',
  'envReflection',
  'innerGlow',
  'ambientRim',
  'aoDarken',
  'frostiness',
  'edgeDarken',
  'bevel',
  'refraction',
  'keyHighlight',
  'fillHighlight',
  'darklight',
] as const satisfies ReadonlyArray<keyof typeof GlassEffectDefaults>;

export const AllTargets = ['web', 'pwa', 'android', 'ios', 'windows', 'macos'] as const;
export const Shapes = ['squircle', 'square', 'circle'] as const;
export const EnclosurePolicies = [...Shapes, 'transparent'] as const;

const ImageMimeTypes = new Set(['image/svg+xml', 'image/png', 'image/jpeg']);

const PercentSchema = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
const HexColorSchema = Schema.String.check(
  Schema.isPattern(/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/, { message: 'Expected a #rrggbb or #rrggbbaa color' }),
);
const SizeSchema = Schema.Int.check(Schema.isBetween({ minimum: 16, maximum: 4096 }));
const AppearanceSchema = Schema.Literals(Appearances);
const NameSchema = Schema.String.check(
  Schema.makeFilter((value: string) => {
    const length = value.trim().length;
    return (length >= 1 && length <= 100) || 'Expected 1 to 100 characters after trimming';
  }),
);

const ToggleSchema = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  value: Schema.optionalKey(PercentSchema),
});

const OptionalNumber = Schema.optionalKey(Schema.Number);
const GlassEffectsSchema = Schema.Struct({
  domeIntensity: OptionalNumber,
  domeRadius: OptionalNumber,
  innerRimWidth: OptionalNumber,
  innerRimLitAlpha: OptionalNumber,
  innerRimShadowAlpha: OptionalNumber,
  innerShadowWidth: OptionalNumber,
  innerShadowAlpha: OptionalNumber,
  outerBorderWidth: OptionalNumber,
  outerBorderAlpha: OptionalNumber,
  specularEdge: OptionalNumber,
  rimIntensity: OptionalNumber,
  bottomHighlight: OptionalNumber,
  envReflection: OptionalNumber,
  innerGlow: OptionalNumber,
  ambientRim: OptionalNumber,
  aoDarken: OptionalNumber,
  frostiness: OptionalNumber,
  edgeDarken: OptionalNumber,
  bevel: OptionalNumber,
  refraction: OptionalNumber,
  keyHighlight: OptionalNumber,
  fillHighlight: OptionalNumber,
  darklight: OptionalNumber,
});

export const GlassSchema = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  specular: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.Literals(['inside', 'outside'])])),
  specularIntensity: Schema.optionalKey(PercentSchema),
  refraction: Schema.optionalKey(Schema.Struct({ enabled: Schema.Boolean })),
  blur: Schema.optionalKey(ToggleSchema),
  translucency: Schema.optionalKey(ToggleSchema),
  shadow: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      value: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 200 }))),
    }),
  ),
  aberration: Schema.optionalKey(PercentSchema),
  effects: Schema.optionalKey(GlassEffectsSchema),
});

export const LayoutSchema = Schema.Struct({
  rotation: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: -360, maximum: 360 }))),
  x: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: -512, maximum: 512 }))),
  y: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: -512, maximum: 512 }))),
  scale: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 1, maximum: 400 }))),
});

const GradientStopSchema = Schema.Struct({
  offset: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  color: HexColorSchema,
});

const GradientSchema = Schema.Struct({
  type: Schema.Literal('gradient'),
  stops: Schema.Array(GradientStopSchema).check(Schema.isMinLength(2), Schema.isMaxLength(8)),
  angle: Schema.optionalKey(Schema.Number),
});

export const FillSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('none') }),
  Schema.Struct({ type: Schema.Literal('solid'), color: HexColorSchema }),
  GradientSchema,
]);

const LayerFields = {
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(NameSchema),
  visible: Schema.optionalKey(Schema.Boolean),
  opacity: Schema.optionalKey(PercentSchema),
  blendMode: Schema.optionalKey(Schema.Literals(BlendModes)),
};

export const ImageLayerSchema = Schema.Struct({
  // Authoring metadata. The renderer sees the resolved source in src.
  artwork: Schema.optionalKey(
    Schema.Struct({
      key: Schema.optionalKey(Schema.String),
      source: Schema.optionalKey(Schema.String),
      element: Schema.optionalKey(Schema.String),
      shape: Schema.optionalKey(ShapeSchema),
    }),
  ),
  type: Schema.optionalKey(Schema.Literal('layer')),
  ...LayerFields,
  src: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  layout: Schema.optionalKey(LayoutSchema),
  fill: Schema.optionalKey(FillSchema),
  liquidGlass: Schema.optionalKey(GlassSchema),
});

export const GroupLayerSchema = Schema.Struct({
  type: Schema.Literal('group'),
  ...LayerFields,
  layers: Schema.optionalKey(Schema.Array(ImageLayerSchema).check(Schema.isMaxLength(MaxLayers))),
});

export const LayerSchema = Schema.Union([ImageLayerSchema, GroupLayerSchema]);

export const BackgroundSchema = Schema.Union([
  Schema.Struct({
    hue: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 360 })),
    tint: Schema.optionalKey(PercentSchema),
    brightness: Schema.optionalKey(PercentSchema),
  }),
  Schema.Struct({ colors: Schema.Tuple([HexColorSchema, HexColorSchema]) }),
  GradientSchema,
]);

export const OutputSchema = Schema.Union([
  Schema.Struct({
    format: Schema.optionalKey(Schema.Literals(['png', 'jpeg'])),
    sizes: Schema.optionalKey(Schema.Array(SizeSchema).check(Schema.isMinLength(1), Schema.isMaxLength(10))),
    modes: Schema.optionalKey(
      Schema.Array(AppearanceSchema).check(Schema.isMinLength(1), Schema.isMaxLength(Appearances.length)),
    ),
    bare: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ zip: Schema.Literal(true) }),
  Schema.Struct({ icon: Schema.Literal(true) }),
]);

/** The native recipe: the Liquid Composer 2.1.0 recipe format that the renderer draws. */
export const NativeRecipeSchema = Schema.Struct({
  name: Schema.optionalKey(NameSchema),
  appearance: Schema.optionalKey(AppearanceSchema),
  background: Schema.optionalKey(BackgroundSchema),
  layers: Schema.optionalKey(Schema.Array(LayerSchema).check(Schema.isMaxLength(MaxLayers))),
  outputs: Schema.optionalKey(Schema.Array(OutputSchema).check(Schema.isMaxLength(MaxOutputs))),
});

export const AssetsSchema = Schema.Struct({
  fallback: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  background: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  favicon: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  monochrome: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  foregroundLayer: Schema.optionalKey(NameSchema),
});

export const LayerOverrideSchema = Schema.Struct({
  visible: Schema.optionalKey(Schema.Boolean),
  opacity: Schema.optionalKey(PercentSchema),
  layout: Schema.optionalKey(LayoutSchema),
  liquidGlass: Schema.optionalKey(GlassSchema),
});

export const ManifestTemplate = Schema.Union([
  Schema.Boolean,
  Schema.String.check(Schema.isPattern(/^(?![a-zA-Z][a-zA-Z\d+.-]*:)(?![/\\]).+\.(?:webmanifest|json)$/iu)),
  Schema.JsonObject,
]).annotate({
  identifier: 'ManifestTemplate',
  description:
    'Set true to generate manifest.webmanifest, or supply an inline object or a local template path. Defaults to false.',
});

const VariantId = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]+$/u));
export const TargetOverrideSchema = Schema.Struct({
  variant: Schema.optionalKey(VariantId),
  standard: Schema.optionalKey(VariantId),
  maskable: Schema.optionalKey(VariantId),
  appleTouch: Schema.optionalKey(VariantId),
  dark: Schema.optionalKey(VariantId),
  monochrome: Schema.optionalKey(VariantId),
  foreground: Schema.optionalKey(Schema.Union([Schema.Literal('original'), FillSchema])),
  effects: Schema.optionalKey(Schema.Literal('none')),
  enabled: Schema.optionalKey(Schema.Boolean),
  appearance: Schema.optionalKey(AppearanceSchema),
  background: Schema.optionalKey(
    Schema.Union([
      BackgroundSchema,
      Schema.Struct({ src: Schema.String.check(Schema.isMinLength(1)) }),
      Schema.Literal('transparent'),
    ]),
  ),
  foregroundScale: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0.1, maximum: 2 }))),
  padding: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 45 }))),
  enclosure: Schema.optionalKey(Schema.Literals(EnclosurePolicies)),
  materialIntensity: Schema.optionalKey(PercentSchema),
  layerOverrides: Schema.optionalKey(Schema.Record(Schema.String, LayerOverrideSchema)),
});

const OptionalTargetOverride = Schema.optionalKey(TargetOverrideSchema);
export const TargetsSchema = Schema.Struct({
  web: OptionalTargetOverride,
  pwa: Schema.optionalKey(
    Schema.Struct({ ...TargetOverrideSchema.fields, manifest: Schema.optionalKey(ManifestTemplate) }),
  ),
  android: OptionalTargetOverride,
  ios: OptionalTargetOverride,
  windows: OptionalTargetOverride,
  macos: OptionalTargetOverride,
});

// Studio stores editing links alongside the portable recipes. Colors in each recipe remain literal.
const ColorBindingSchema = Schema.Struct({
  fallback: Schema.optionalKey(Schema.Boolean),
  child: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  design: Schema.Literals(['default', 'dark']),
  layer: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  slot: Schema.Literals(['background', 'top', 'bottom', 'background-stop', 'fill', 'stop', 'svg']),
  index: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
const ColorVariableSchema = Schema.Struct({
  name: NameSchema,
  color: HexColorSchema,
  bindings: Schema.Array(ColorBindingSchema),
});

// Target directories are portable paths inside the build root, including when used as ZIP entries.
const OutputSubdirectory = Schema.String.check(
  // oxlint-disable-next-line no-control-regex -- Exclude control characters in both runtime and JSON Schema validators.
  Schema.isPattern(/^(?:\.|(?:\.\/)?(?!\/)(?![\s\S]*[ .](?:\/|$))[^\\:*?"<>|\u0000-\u001f\u007f-\u009f]+)$/u),
).annotate({ description: 'Relative output directory. Use forward slashes or "." for the build root.' });
const ExportSchema = Schema.Struct({
  file: Schema.String.check(
    Schema.isPattern(
      // oxlint-disable-next-line no-control-regex -- Exclude control characters in portable paths.
      /^(?:[^/\\:*?"<>|\u0000-\u001f\u007f-\u009f]+(?<![ .])\/)*[^/\\:*?"<>|\u0000-\u001f\u007f-\u009f]+\.(?:svg|png)$/u,
    ),
  ).annotate({ description: 'Relative SVG or PNG path under output.dir.' }),
  size: Schema.optionalKey(SizeSchema),
  variant: Schema.optionalKey(VariantId),
}).annotate({ identifier: 'CustomExport' });
export const IconOutputSchema = Schema.Struct({
  exports: Schema.optionalKey(Schema.Array(ExportSchema).check(Schema.isMaxLength(MaxOutputs))),
  manifest: Schema.optionalKey(
    Schema.Boolean.annotate({ description: 'Include build-manifest.json in the output. Defaults to false.' }),
  ),
  dir: Schema.optionalKey(Schema.String.check(Schema.isPattern(/\S/u))),
  targets: Schema.optionalKey(Schema.Record(Schema.Literals(AllTargets), Schema.optionalKey(OutputSubdirectory))),
}).annotate({ identifier: 'Output' });
export type IconOutput = typeof IconOutputSchema.Type;

const DesignSchema = Schema.Struct({
  recipe: NativeRecipeSchema,
  fallback: Schema.optionalKey(BackgroundSchema),
  assets: Schema.optionalKey(AssetsSchema),
  // Studio tracks explicit choices even if they currently equal the default. Renderers use the complete recipe.
  overrides: Schema.optionalKey(
    Schema.Struct({
      background: Schema.Boolean,
      layers: Schema.Array(Schema.Array(Schema.String)),
    }),
  ),
});
const MonoLayersSchema = Schema.Array(
  Schema.Struct({
    visible: Schema.optionalKey(Schema.Boolean),
    layout: Schema.optionalKey(LayoutSchema),
  }),
).check(Schema.isMaxLength(MaxLayers));
const VariantSchema = Schema.Struct({
  name: NameSchema,
  type: Schema.optionalKey(Schema.Literal('monochrome')),
  design: Schema.optionalKey(DesignSchema),
  monoLayers: Schema.optionalKey(MonoLayersSchema),
  bindings: Schema.optionalKey(Schema.Array(ColorVariableSchema)),
});

/** Version 1 of the compiler wrapper around a native recipe. */
export const IconConfigV1Schema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  fallback: Schema.optionalKey(BackgroundSchema),
  output: Schema.optionalKey(IconOutputSchema),
  documentSchema: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  assetSources: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  colorVariables: Schema.optionalKey(Schema.Array(ColorVariableSchema)),
  // Studio folders span adjacent layers. Only shared glass needs a combined surface.
  layerGroups: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: NameSchema,
        id: Schema.optionalKey(Schema.String),
        sharedGlass: Schema.optionalKey(Schema.Boolean),
        start: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MaxLayers - 1 })),
        count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MaxLayers })),
      }),
    ).check(Schema.isMaxLength(MaxLayers)),
  ),
  recipe: NativeRecipeSchema,
  assets: Schema.optionalKey(AssetsSchema),
  targets: Schema.optionalKey(TargetsSchema),
  dark: Schema.optionalKey(DesignSchema),
  monoLayers: Schema.optionalKey(MonoLayersSchema),
  variants: Schema.optionalKey(Schema.Record(VariantId, VariantSchema)),
  androidThemed: Schema.optionalKey(Schema.Literals(['off', 'logo', 'asset'])),
});

export type AppearanceMode = (typeof Appearances)[number];
export type BlendMode = (typeof BlendModes)[number];
export type TargetName = (typeof AllTargets)[number];
export type EnclosurePolicy = (typeof EnclosurePolicies)[number];
export type GlassEffectKey = keyof typeof GlassEffectDefaults;
export type NativeRecipe = typeof NativeRecipeSchema.Type;
export type LayerSpec = typeof LayerSchema.Type;
export type ImageLayerSpec = typeof ImageLayerSchema.Type;
export type GroupLayerSpec = typeof GroupLayerSchema.Type;
export type GlassSpec = typeof GlassSchema.Type;
export type LayoutSpec = typeof LayoutSchema.Type;
export type FillSpec = typeof FillSchema.Type;
export type BackgroundSpec = typeof BackgroundSchema.Type;
export type OutputSpec = typeof OutputSchema.Type;
export type IconAssets = typeof AssetsSchema.Type;
export type LayerOverride = typeof LayerOverrideSchema.Type;
export type TargetOverride = typeof TargetOverrideSchema.Type;
export type TargetBackground = NonNullable<TargetOverride['background']>;
export type IconConfigV1 = typeof IconConfigV1Schema.Type;

/** A validated recipe document, normalized to the wrapper form whatever shape it arrived in. */
export interface ParsedRecipeDocument {
  /** `wrapped` for an `IconConfigV1` document, `native` for a bare Liquid Composer recipe. */
  readonly format: 'wrapped' | 'native';
  readonly config: IconConfigV1;
  readonly filePath?: string;
}

/** A located entry of the layer tree, in recipe order (top to bottom). */
export interface LayerEntry {
  /** Dotted path inside the native recipe, such as `layers.1.layers.0`. */
  readonly path: string;
  readonly layer: LayerSpec;
  /** Set when the entry is a child of a group. */
  readonly parent?: GroupLayerSpec;
}

/** Lists every layer and group, top to bottom, with group children after their group. */
export function listLayerEntries(recipe: NativeRecipe): ReadonlyArray<LayerEntry> {
  return (recipe.layers ?? []).flatMap((layer, index): ReadonlyArray<LayerEntry> => {
    const path = `layers.${index}`;
    if (layer.type !== 'group') {
      return [{ path, layer }];
    }
    return [
      { path, layer },
      ...(layer.layers ?? []).map((child, childIndex) => ({
        path: `${path}.layers.${childIndex}`,
        layer: child,
        parent: layer,
      })),
    ];
  });
}

/** How Liquid Composer reads a layer `src`: inline markup, a data URL, or (CLI only) a file path. */
export function getSourceKind(src: string): 'data' | 'svg' | 'path' {
  if (/^data:/i.test(src)) {
    return 'data';
  }
  return src.trimStart().startsWith('<') ? 'svg' : 'path';
}

export function getDataUrlMimeType(src: string): string {
  return /^data:([^;,]*)/i.exec(src)?.[1]?.toLowerCase() ?? '';
}

const WrapperOnlyKeys = new Set([
  'schemaVersion',
  'recipe',
  'assets',
  'targets',
  'dark',
  'androidThemed',
  'monoLayers',
  'colorVariables',
  'layerGroups',
]);

/**
 * Validates a recipe document. Accepts both an `IconConfigV1` wrapper (`schemaVersion: 1`) and a bare
 * native Liquid Composer recipe, which is normalized to a wrapper without assets or targets.
 */
export const parseComposition = Effect.fnUntraced(function* (
  raw: unknown,
  filePath?: string,
): Effect.fn.Return<ParsedRecipeDocument, RecipeError> {
  const isObject = typeof raw === 'object' && raw !== null && !Array.isArray(raw);
  if (!isObject) {
    return yield* failWith([{ path: '(root)', message: 'Expected a JSON object', code: 'invalid_type' }], filePath);
  }

  const isWrapped = Object.keys(raw).some((key) => WrapperOnlyKeys.has(key));
  if (!isWrapped) {
    const recipe = yield* decode(NativeRecipeSchema, raw, '', filePath);
    yield* checkRecipeSemantics(recipe, '', filePath);
    return { format: 'native', config: { schemaVersion: 1, recipe }, ...(filePath && { filePath }) };
  }

  if (!('schemaVersion' in raw)) {
    return yield* failWith(
      [
        {
          path: 'schemaVersion',
          message: 'Missing key; a wrapped config needs "schemaVersion": 1 next to "recipe"',
          code: 'missing_key',
        },
      ],
      filePath,
    );
  }

  const config = yield* decode(IconConfigV1Schema, raw, '', filePath);
  yield* checkRecipeSemantics(config.recipe, 'recipe.', filePath);
  yield* checkConfigReferences(config, filePath);
  const references: Array<ValidationIssue> = [];
  function checkVariant(id: string | undefined, path: string, monochrome = false) {
    if (id === undefined || (id === 'default' && !monochrome)) {
      return;
    }
    const entry = config.variants && Object.hasOwn(config.variants, id) ? config.variants[id] : undefined;
    if (!entry || (entry.type === 'monochrome') !== monochrome) {
      references.push({
        path,
        message: !entry
          ? 'Unknown variant "' + id + '"'
          : monochrome
            ? 'Choose a monochrome variant'
            : 'Choose a color variant',
        code: 'invalid_variant',
      });
    }
  }
  const variantNames = new Set(['Default']);
  for (const [id, entry] of Object.entries(config.variants ?? {})) {
    const name = entry.name.trim();
    if (variantNames.has(name)) {
      references.push({
        path: 'variants.' + id + '.name',
        message: 'Choose a unique variant name. "' + name + '" is already in use.',
        code: 'invalid_variant',
      });
    }
    variantNames.add(name);
    if (id === 'default' || id === '__proto__') {
      references.push({ path: 'variants.' + id, message: 'Reserved variant ID', code: 'invalid_variant' });
    }
    if (!entry.design && entry.type !== 'monochrome') {
      references.push({
        path: 'variants.' + id,
        message: 'Expected a color design or monochrome layers',
        code: 'invalid_variant',
      });
    }
    if (entry.design) {
      yield* checkRecipeSemantics(entry.design.recipe, 'variants.' + id + '.', filePath);
      yield* checkConfigReferences(entry.design, filePath, 'variants.' + id + '.');
    }
  }
  for (const [target, settings] of Object.entries(config.targets ?? {})) {
    for (const slot of ['variant', 'standard', 'maskable', 'appleTouch', 'dark', 'monochrome'] as const) {
      checkVariant(settings?.[slot], 'targets.' + target + '.' + slot, slot === 'monochrome');
    }
  }
  for (const [i, item] of (config.output?.exports ?? []).entries()) {
    checkVariant(item.variant, 'output.exports.' + i + '.variant');
  }
  if (references.length) {
    return yield* failWith(references, filePath);
  }
  const folders = config.layerGroups ?? [];
  for (const [i, group] of folders.entries()) {
    const end = group.start + group.count;
    const members = config.recipe.layers?.slice(group.start, end);
    const crossing = folders.slice(0, i).some((other) => {
      const otherEnd = other.start + other.count;
      if (other.start >= end || group.start >= otherEnd) {
        return false;
      }
      const identical = other.start === group.start && otherEnd === end;
      const nested = other.start <= group.start && end <= otherEnd;
      const enclosing = group.start <= other.start && otherEnd <= end;
      return identical || !(nested || enclosing);
    });
    if (members?.length !== group.count || members.some((layer) => layer.type === 'group') || crossing) {
      return yield* failWith(
        [
          {
            path: `layerGroups.${i}`,
            message:
              'Folders must span adjacent image layers. They may nest but cannot partially overlap or cover the same range.',
            code: 'invalid_group',
          },
        ],
        filePath,
      );
    }
  }
  if (config.dark) {
    yield* checkRecipeSemantics(config.dark.recipe, 'dark.recipe.', filePath);
    yield* checkConfigReferences(config.dark, filePath, 'dark.');
  }
  return { format: 'wrapped', config, ...(filePath && { filePath }) };
});

export function decode<S extends Schema.Decoder<unknown>>(schema: S, raw: unknown, prefix: string, filePath?: string) {
  return Effect.suspend(() => {
    const result = Schema.decodeUnknownResult(schema)(raw, { errors: 'all', onExcessProperty: 'error' });
    if (result._tag === 'Success') {
      return Effect.succeed(result.success);
    }
    const issues = flattenIssues(result.failure.issue, []).map((issue) => ({
      ...issue,
      path: prefix + issue.path,
    }));
    return failWith(issues, filePath);
  });
}

function failWith(issues: ReadonlyArray<ValidationIssue>, filePath?: string) {
  const location = filePath ? `${filePath}: ` : '';
  const summary = issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ');
  return Effect.fail(
    new RecipeError({
      message: `${location}Invalid recipe: ${summary}`,
      issues,
      ...(filePath && { filePath }),
    }),
  );
}

/** Rules the native `RecipeSchema.superRefine` and `apply()` enforce beyond field shapes. */
function checkRecipeSemantics(recipe: NativeRecipe, prefix: string, filePath?: string) {
  const entries = listLayerEntries(recipe);
  const seen = new Set<string>();
  const issues = entries.flatMap(({ path, layer }): ReadonlyArray<ValidationIssue> => {
    const found: Array<ValidationIssue> = [];
    const name = layer.name?.trim();
    if (name !== undefined && seen.has(name)) {
      found.push({ path: `${prefix}${path}.name`, message: `Duplicate layer name "${name}"`, code: 'duplicate_name' });
    }
    if (name !== undefined) {
      seen.add(name);
    }
    const hasUnsupportedDataUrl =
      layer.type !== 'group' &&
      layer.src !== undefined &&
      getSourceKind(layer.src) === 'data' &&
      !ImageMimeTypes.has(getDataUrlMimeType(layer.src));
    if (hasUnsupportedDataUrl) {
      found.push({
        path: `${prefix}${path}.src`,
        message: 'Only svg, png and jpeg data: URLs are supported',
        code: 'unsupported_image',
      });
    }
    return found;
  });
  if (entries.length > MaxLayers) {
    issues.push({
      path: `${prefix}layers`,
      message: `At most ${MaxLayers} layers and groups`,
      code: 'too_many_layers',
    });
  }
  return issues.length > 0 ? failWith(issues, filePath) : Effect.void;
}

/** Wrapper fields that name layers must name layers that exist, with fields that apply to them. */
function checkConfigReferences(
  config: Pick<IconConfigV1, 'recipe' | 'assets' | 'targets'>,
  filePath?: string,
  prefix = '',
) {
  const layersByName = new Map(
    listLayerEntries(config.recipe)
      .filter((entry) => entry.layer.name !== undefined)
      .map((entry) => [entry.layer.name?.trim(), entry.layer]),
  );
  const knownNames = [...layersByName.keys()].join(', ') || 'none';
  const issues: Array<ValidationIssue> = [];

  const foregroundName = config.assets?.foregroundLayer;
  if (foregroundName !== undefined) {
    const layer = layersByName.get(foregroundName.trim());
    if (!layer) {
      issues.push({
        path: `${prefix}assets.foregroundLayer`,
        message: `No layer named "${foregroundName}". Layers: ${knownNames}`,
        code: 'unknown_layer',
      });
    }
    if (layer?.type === 'group') {
      issues.push({
        path: `${prefix}assets.foregroundLayer`,
        message: `"${foregroundName}" is a group; name an image layer`,
        code: 'invalid_layer',
      });
    }
  }

  for (const target of AllTargets) {
    for (const [name, override] of Object.entries(config.targets?.[target]?.layerOverrides ?? {})) {
      const path = `targets.${target}.layerOverrides.${name}`;
      const layer = layersByName.get(name.trim());
      if (!layer) {
        issues.push({ path, message: `No layer named "${name}". Layers: ${knownNames}`, code: 'unknown_layer' });
        continue;
      }
      const groupOnlyMisuse = layer.type === 'group' && (override.layout ?? override.liquidGlass) !== undefined;
      if (groupOnlyMisuse) {
        issues.push({
          path,
          message: `"${name}" is a group; groups only take visible and opacity overrides`,
          code: 'invalid_override',
        });
      }
    }
  }

  return issues.length > 0 ? failWith(issues, filePath) : Effect.void;
}

const FormatLeaf = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => {
    if (issue._tag === 'UnexpectedKey') {
      return 'Unknown field';
    }
    if (issue._tag === 'MissingKey') {
      return 'Missing required field';
    }
    return SchemaIssue.defaultLeafHook(issue);
  },
});

/**
 * Flattens a schema issue tree into path/message pairs. For a union that matched no member, only the member
 * with the fewest issues is reported (as the native `formatIssues` does), so a typo in a group layer is not
 * buried under every image-layer complaint.
 */
function flattenIssues(issue: SchemaIssue.Issue, path: ReadonlyArray<PropertyKey>): Array<ValidationIssue> {
  switch (issue._tag) {
    case 'Pointer': {
      return flattenIssues(issue.issue, [...path, ...issue.path]);
    }
    case 'Composite': {
      return issue.issues.flatMap((child) => flattenIssues(child, path));
    }
    case 'AnyOf': {
      if (issue.issues.length === 0) {
        break;
      }
      const candidates = issue.issues.map((child) => flattenIssues(child, path));
      return candidates.reduce((best, next) => (next.length < best.length ? next : best));
    }
    default: {
      break;
    }
  }
  return FormatLeaf(issue).issues.map((leaf) => describeIssue([...path, ...(leaf.path ?? [])], leaf.message));
}

function describeIssue(segments: ReadonlyArray<unknown>, message: string): ValidationIssue {
  const keys = segments.map(String);
  const path = keys.join('.') || '(root)';
  if (message !== 'Unknown field') {
    return { path, message, code: 'invalid_value' };
  }

  const key = keys.at(-1) ?? '';
  const parent = keys.at(-2);
  if (parent === 'effects') {
    return {
      path,
      message: `Unknown effect "${key}"; valid keys: ${GlassEffectKeys.join(', ')}`,
      code: 'unknown_effect',
    };
  }
  if (parent === 'targets' && keys.length === 2) {
    return {
      path,
      message: `Unknown target "${key}"; valid targets: ${AllTargets.join(', ')}`,
      code: 'unknown_target',
    };
  }
  return { path, message: `Unknown field "${key}"`, code: 'unknown_field' };
}
