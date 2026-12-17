// Convert the editable parts of Apple's icon.json and Assets/ into Studio's shared layer stack.
import { canonicalColor, BlendModes, CanvasSize, MaxLayers, readImageSize } from '@icon-studio/core/browser';
import type { FillSpec, IconConfigV1, ImageLayerSpec, LayerSpec, NativeRecipe } from '@icon-studio/core/browser';
import { Predicate, Schema } from 'effect';

import { darkOverrides } from '#studio/dark';
import { getUniqueName } from '#studio/state';
import type { ImportedFile } from '#studio/state';

const Position = Schema.Struct({
  scale: Schema.optionalKey(Schema.Number),
  'translation-in-points': Schema.optionalKey(Schema.Tuple([Schema.Number, Schema.Number])),
});
const Point = Schema.Struct({ x: Schema.Number, y: Schema.Number });
const Fill = Schema.Union([
  Schema.Literal('automatic'),
  Schema.Struct({ solid: Schema.String }),
  Schema.Struct({
    'linear-gradient': Schema.Tuple([Schema.String, Schema.String]),
    orientation: Schema.optionalKey(Schema.Struct({ start: Point, stop: Point })),
  }),
]);
const Common = {
  name: Schema.optionalKey(Schema.String),
  'blend-mode': Schema.optionalKey(Schema.Literals(BlendModes)),
  position: Schema.optionalKey(Position),
  hidden: Schema.optionalKey(Schema.Boolean),
  opacity: Schema.optionalKey(Schema.Number),
};
const Layer = Schema.Struct({
  ...Common,
  'image-name': Schema.String,
  fill: Schema.optionalKey(Fill),
  glass: Schema.optionalKey(Schema.Boolean),
});
const Group = Schema.Struct({
  ...Common,
  layers: Schema.Array(Layer).check(Schema.isMaxLength(MaxLayers)),
  'blur-material': Schema.optionalKey(Schema.NullOr(Schema.Number)),
  shadow: Schema.optionalKey(
    Schema.Struct({ kind: Schema.optionalKey(Schema.String), opacity: Schema.optionalKey(Schema.Number) }),
  ),
  specular: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.Literals(['inside', 'outside'])])),
  translucency: Schema.optionalKey(
    Schema.Struct({ enabled: Schema.Boolean, value: Schema.optionalKey(Schema.Number) }),
  ),
  refractivity: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.Boolean,
      depth: Schema.optionalKey(Schema.Number),
      strength: Schema.optionalKey(Schema.Number),
    }),
  ),
});
const Document = Schema.Struct({
  fill: Schema.optionalKey(Fill),
  groups: Schema.Array(Group).check(Schema.isMaxLength(2 * MaxLayers)),
});

// Only specialize document, group and layer fields. Leave unrelated platform metadata alone.
function appearance(raw: unknown, mode: 'default' | 'dark') {
  function specialize(input: unknown) {
    if (!Predicate.isObject(input)) {
      throw new Error('Expected an Apple icon document with groups and image layers.');
    }
    const node = { ...input };
    for (const [key, values] of Object.entries(input)) {
      if (key.endsWith('-specializations') && Array.isArray(values)) {
        const choices = values.filter(Predicate.isObject);
        const chosen =
          choices.find((item) => item.appearance === mode) ?? choices.find((item) => item.appearance === undefined);
        if (chosen) {
          node[key.slice(0, -'-specializations'.length)] = chosen.value;
        }
      }
    }
    return node;
  }
  const root = specialize(raw);
  if (Array.isArray(root.groups)) {
    root.groups = root.groups.map((entry: unknown) => {
      const group = specialize(entry);
      if (Array.isArray(group.layers)) {
        group.layers = group.layers.map(specialize);
      }
      return group;
    });
  }
  return Schema.decodeUnknownSync(Document)(root);
}

function color(value: string) {
  if (/^#[a-f\d]{6}(?:[a-f\d]{2})?$/i.test(value)) {
    return canonicalColor(value.toUpperCase());
  }
  const [profile, channels] = value.split(':');
  const rgb = channels?.split(',').map(Number);
  if (
    !rgb ||
    rgb.length < 3 ||
    rgb.length > 4 ||
    !rgb.every(Number.isFinite) ||
    (rgb[3] ?? 1) < 0 ||
    (rgb[3] ?? 1) > 1
  ) {
    throw new Error(`Unsupported Apple fill "${value}". Use an RGB or RGBA color.`);
  }
  const alpha = Math.round((rgb[3] ?? 1) * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
  if (profile === 'display-p3' && typeof document !== 'undefined') {
    const ctx = document.createElement('canvas').getContext('2d');
    if (ctx && CSS.supports('color', 'color(display-p3 1 0 0)')) {
      ctx.fillStyle = `color(display-p3 ${rgb.slice(0, 3).join(' ')})`;
      ctx.fillRect(0, 0, 1, 1);
      return canonicalColor(
        '#' +
          Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), (n) => n.toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase() +
          alpha,
      );
    }
  }
  if (profile !== 'srgb' && profile !== 'extended-srgb') {
    throw new Error(`Unsupported color space "${profile}". Convert the icon to sRGB.`);
  }
  return canonicalColor(
    '#' +
      rgb
        .slice(0, 3)
        .map((n) =>
          Math.round(Math.min(1, Math.max(0, n)) * 255)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')
        .toUpperCase() +
      alpha,
  );
}

function layerFill(fill: typeof Fill.Type | undefined): Extract<FillSpec, { type: 'solid' | 'gradient' }> | undefined {
  if (!fill || fill === 'automatic') {
    return;
  }
  if ('solid' in fill) {
    return { type: 'solid', color: color(fill.solid) };
  }
  const [first, last] = fill['linear-gradient'];
  const { start, stop } = fill.orientation ?? { start: { x: 0.5, y: 0 }, stop: { x: 0.5, y: 1 } };
  const dx = stop.x - start.x;
  const dy = stop.y - start.y;
  // Project the Apple endpoints onto the gradient axis across the entire square.
  const span = Math.abs(dx) + Math.abs(dy);
  if (!span) {
    throw new Error('The Apple gradient has no direction. Separate the start and end points in Icon Composer.');
  }
  const angle = (Math.round((Math.atan2(dx, -dy) * 180_000) / Math.PI + 360_000) % 360_000) / 1000;
  function offset(point: typeof Point.Type) {
    const value = 0.5 + ((point.x - 0.5) * dx + (point.y - 0.5) * dy) / span;
    return Math.min(1, Math.max(0, Number(value.toFixed(6))));
  }
  return {
    type: 'gradient',
    angle,
    stops: [
      { offset: offset(start), color: color(first) },
      { offset: offset(stop), color: color(last) },
    ],
  };
}

function backgroundFill(value: typeof Fill.Type | undefined): NativeRecipe['background'] {
  const fill = layerFill(value);
  if (!fill) {
    return;
  }
  if (fill.type === 'solid') {
    return { colors: [fill.color, fill.color] };
  }
  const [first, last] = fill.stops;
  if (fill.angle === 180 && first?.offset === 0 && last?.offset === 1) {
    return { colors: [first.color, last.color] };
  }
  return fill;
}

function percent(value: number) {
  return Math.round(value * 100_000) / 1000;
}

function imageLayer(
  layer: typeof Layer.Type,
  group: typeof Group.Type,
  files: ReadonlyMap<string, ImportedFile>,
  name: string,
): ImageLayerSpec {
  const file = layer['image-name'];
  const src = 'Assets/' + file;
  const asset = files.get(src);
  if (!asset || /[/\\]/.test(file)) {
    throw new Error(`Missing ${src}. Open the complete .icon folder or its ZIP.`);
  }
  const size =
    typeof asset.content === 'string'
      ? readImageSize(new TextEncoder().encode(asset.content), 'image/svg+xml')
      : readImageSize(asset.content, 'image/png');
  if (!size.width || !size.height) {
    throw new Error(`Cannot read the dimensions of ${src}.`);
  }
  const groupScale = group.position?.scale ?? 1;
  const [gx, gy] = group.position?.['translation-in-points'] ?? [0, 0];
  const [x, y] = layer.position?.['translation-in-points'] ?? [0, 0];
  const blur = group['blur-material'];
  const refraction = group.refractivity;
  return {
    name,
    src,
    fill: layerFill(layer.fill),
    visible: !layer.hidden,
    opacity: percent(layer.opacity ?? 1),
    blendMode: layer['blend-mode'] ?? 'normal',
    layout: {
      scale: percent((groupScale * (layer.position?.scale ?? 1) * Math.max(size.width, size.height)) / CanvasSize),
      x: percent((gx + x * groupScale) / CanvasSize),
      y: percent((gy + y * groupScale) / CanvasSize),
    },
    liquidGlass: {
      enabled: layer.glass ?? true,
      specular: group.specular,
      blur: blur === null || blur === undefined ? { enabled: false } : { enabled: true, value: percent(blur) },
      shadow: group.shadow && { enabled: group.shadow.kind !== 'none', value: percent(group.shadow.opacity ?? 0.5) },
      translucency: group.translucency && {
        enabled: group.translucency.enabled,
        value: percent(group.translucency.value ?? 0.5),
      },
      refraction: refraction && { enabled: refraction.enabled },
      effects: refraction && {
        bevel: percent((12.8 + (refraction.depth ?? 0) * 243.2) / CanvasSize),
        refraction: percent(refraction.strength ?? 0.5),
      },
    },
  };
}

function design(name: string, doc: typeof Document.Type, files: ReadonlyMap<string, ImportedFile>) {
  const layers: Array<LayerSpec> = [];
  const folders: Array<NonNullable<IconConfigV1['layerGroups']>[number]> = [];
  for (const group of doc.groups) {
    const members: Array<ImageLayerSpec> = [];
    for (const layer of group.layers) {
      const label = layer.name?.trim() || layer['image-name'].replace(/\.[^.]+$/, '');
      members.push(imageLayer(layer, group, files, getUniqueName(label, [...layers, ...members])));
    }
    if (!members.length) {
      continue;
    }
    const opacity = percent(group.opacity ?? 1);
    const blendMode = group['blend-mode'] ?? 'normal';
    // Keep compositing on the group when moving it onto each child would change overlapping pixels.
    if (members.length > 1 && (opacity !== 100 || blendMode !== 'normal')) {
      layers.push({
        type: 'group',
        name: getUniqueName(group.name || 'Group', [...layers, ...members]),
        visible: !group.hidden,
        opacity,
        blendMode,
        layers: members,
      });
      continue;
    }
    if (members.length > 1) {
      const title = getUniqueName(group.name || 'Group', folders);
      folders.push({ start: layers.length, count: members.length, name: title });
    }
    for (const member of members) {
      layers.push({
        ...member,
        visible: !group.hidden && member.visible,
        opacity: percent(((member.opacity ?? 100) * opacity) / 10_000),
        blendMode: blendMode === 'normal' ? member.blendMode : blendMode,
      });
    }
  }
  const recipe: NativeRecipe = { name, layers, background: backgroundFill(doc.fill) };
  return { recipe, folders };
}

export function isAppleDocument(raw: unknown) {
  return Predicate.isObject(raw) && Array.isArray(raw.groups);
}

export function importAppleDocument(raw: unknown, folder: string, assets: ReadonlyArray<ImportedFile>): IconConfigV1 {
  const name =
    folder
      .split('/')
      .at(-1)
      ?.replace(/\.icon$/i, '')
      .slice(0, 100) || 'App Icon';
  const files = new Map(assets.map((asset) => [asset.path, asset]));
  const light = appearance(raw, 'default');
  const night = appearance(raw, 'dark');
  // Our Apple exporter writes separate Default and Dark stacks with complementary hidden flags.
  const half = light.groups.length / 2;
  const paired =
    light.groups.some((group, i) => group.hidden !== night.groups[i]?.hidden) &&
    Number.isInteger(half) &&
    half > 0 &&
    light.groups.slice(0, half).every((group, index) => {
      const other = night.groups[index + half];
      return (
        night.groups[index]?.hidden &&
        light.groups[index + half]?.hidden &&
        other?.layers.length === group.layers.length &&
        group.layers.every((layer, i) => layer.name && layer.name === other.layers[i]?.name)
      );
    });
  const primary = design(name, paired ? { ...light, groups: light.groups.slice(0, half) } : light, files);
  const config: IconConfigV1 = {
    schemaVersion: 1,
    recipe: primary.recipe,
    androidThemed: 'off',
    ...(primary.folders.length && { layerGroups: primary.folders }),
  };
  if (!paired && JSON.stringify(light) === JSON.stringify(night)) {
    return config;
  }
  const dark = design(name, paired ? { ...night, groups: night.groups.slice(half) } : night, files);
  const shared = { ...config, dark: { recipe: dark.recipe } };
  return {
    ...config,
    variants: { dark: { name: 'Dark', design: { recipe: dark.recipe, overrides: darkOverrides(shared) } } },
    targets: { ios: { dark: 'dark' } },
  };
}
