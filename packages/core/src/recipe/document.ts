// Compile the portable layer tree into a render plan. The renderer never needs to look up IDs or variables.
import { Effect, Schema } from 'effect';
import { canonicalColor } from './color.ts';
import { RecipeError } from '#errors';
import { IconDocumentSchema, omitUndefined } from './document-schema.ts';
import type {
  DocumentVariant,
  VariantLayerPatch,
  DocumentGlass,
  DocumentLayer,
  IconDocument,
  PlateFill,
} from './document-schema.ts';
import { AllTargets, decode, getSourceKind, parseComposition } from './schema.ts';
import type {
  BackgroundSpec,
  FillSpec,
  GlassSpec,
  IconConfigV1,
  ImageLayerSpec,
  LayerSpec,
  LayoutSpec,
  TargetName,
  TargetOverride,
} from './schema.ts';
import { ShapeSchema, shapeSvg } from './shapes.ts';
import { extractSvgElement } from './svg-elements.ts';
import { listSvgStyles } from './svg.ts';
import { decodeDataUrl } from './encoding.ts';

interface Plate {
  background?: BackgroundSpec;
  source?: string;
}

type Variable = NonNullable<IconConfigV1['colorVariables']>[number];
type Binding = Variable['bindings'][number];
type Design = Binding['design'];
type Artwork = NonNullable<ImageLayerSpec['artwork']>;
type Mono = NonNullable<IconConfigV1['monoLayers']>[number];

export function isDocument(raw: unknown) {
  return typeof raw === 'object' && raw !== null && ('$version' in raw || '$schema' in raw || 'version' in raw);
}

export const parseRecipeDocument = Effect.fnUntraced(function* (raw: unknown, filePath?: string) {
  if (!isDocument(raw)) {
    return yield* parseComposition(raw, filePath);
  }
  const document = yield* decode(IconDocumentSchema, raw, '', filePath);
  return yield* compileDocument(document, new Map(), filePath);
});

export const compileDocument = Effect.fnUntraced(function* (
  document: IconDocument,
  sources: ReadonlyMap<string, string>,
  filePath?: string,
) {
  const config = yield* Effect.try({
    try: () => toComposition(document, sources),
    catch: (cause) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      const path = message.split(':')[0] ?? 'layers';
      return new RecipeError({
        filePath,
        message: `${filePath ?? 'icon.json'}: ${message}`,
        issues: [{ path, message }],
      });
    },
  });
  // Optional render-plan properties are represented by absent keys at the validation boundary.
  return yield* parseComposition(omitUndefined(config), filePath);
});

function layout({ scale, x, y, rotation }: LayoutSpec) {
  return scale === undefined && x === undefined && y === undefined && rotation === undefined
    ? undefined
    : { scale, x, y, rotation };
}

const toggle = (v: DocumentGlass['shadow']) =>
  typeof v === 'number' ? { enabled: true, value: v } : typeof v === 'boolean' ? { enabled: v } : v;

function glass(input: DocumentGlass | boolean | undefined): GlassSpec | undefined {
  if (input === undefined) {
    return;
  }
  if (typeof input === 'boolean') {
    return { enabled: input };
  }
  const { blur, shadow, translucency, refraction, ...rest } = input;
  return {
    enabled: true,
    ...rest,
    blur: toggle(blur),
    shadow: toggle(shadow),
    translucency: toggle(translucency),
    refraction:
      typeof refraction === 'number'
        ? { enabled: true }
        : typeof refraction === 'boolean'
          ? { enabled: refraction }
          : refraction,
    effects: typeof refraction === 'number' ? { ...rest.effects, refraction } : rest.effects,
  };
}

function combineGlass(base: GlassSpec | undefined, patch: VariantLayerPatch['effects']): GlassSpec | undefined {
  if (!patch) {
    return base;
  }
  const value = glass(patch.glass);
  if (!base || !value) {
    return value;
  }
  return {
    ...base,
    ...value,
    enabled: typeof patch.glass === 'boolean' ? patch.glass : (patch.glass.enabled ?? base.enabled),
    blur: value.blur ? { ...base.blur, ...value.blur } : base.blur,
    shadow: value.shadow ? { ...base.shadow, ...value.shadow } : base.shadow,
    translucency: value.translucency ? { ...base.translucency, ...value.translucency } : base.translucency,
    refraction: value.refraction ?? base.refraction,
    effects: value.effects ? { ...base.effects, ...value.effects } : base.effects,
  };
}
function overrideKeys(patch: VariantLayerPatch) {
  const keys: Array<string> = [];
  for (const key of Object.keys(patch)) {
    if (key === 'styles' || key === 'stops') {
      for (const i of Object.keys(patch[key] ?? {})) {
        keys.push((key === 'styles' ? 'svg.' : 'stop.') + i);
      }
    } else if (key === 'effects') {
      const settings = patch.effects?.glass;
      if (typeof settings === 'boolean') {
        keys.push('liquidGlass.enabled');
      } else {
        for (const [property, value] of Object.entries(settings ?? {})) {
          const field = 'liquidGlass.' + property;
          if (property === 'refraction') {
            keys.push(field);
            if (typeof value === 'number') {
              keys.push('liquidGlass.effects.refraction');
            }
          } else if (typeof value === 'object' && value) {
            keys.push(...Object.keys(value).map((k) => field + '.' + k));
          } else if (['blur', 'shadow', 'translucency'].includes(property)) {
            keys.push(field + '.enabled');
            if (typeof value === 'number') {
              keys.push(field + '.value');
            }
          } else {
            keys.push(field);
          }
        }
      }
    } else if (key === 'asset' || key === 'element' || key === 'shape') {
      keys.push('src');
    } else {
      keys.push(['scale', 'x', 'y', 'rotation'].includes(key) ? 'layout.' + key : key);
    }
  }
  return [...new Set(keys)];
}

// Select only the geometry and source paint, leaving layer overrides on the document.
const getShape = Schema.decodeUnknownSync(ShapeSchema);

function toComposition(doc: IconDocument, sources: ReadonlyMap<string, string>): IconConfigV1 {
  const base = compileDesign(doc, sources);
  const variants = Object.entries(doc.variants ?? {}).map(([id, variant]) => {
    const config = compileDesign(doc, sources, id, variant);
    const bindings = config.colorVariables?.flatMap((variable) => {
      const local = variable.bindings.filter((binding) => binding.design === 'dark');
      return local.length ? [{ ...variable, bindings: local }] : [];
    });
    return [
      id,
      'type' in variant && variant.type === 'monochrome'
        ? { name: variant.name, type: variant.type, monoLayers: config.monoLayers }
        : { name: variant.name, design: config.dark, bindings: bindings?.length ? bindings : undefined },
    ] as const;
  });
  return { ...base, variants: Object.fromEntries(variants) };
}

// Resolve each variant directly against the same immutable layer tree and shared source map.
function compileDesign(
  doc: IconDocument,
  sources: ReadonlyMap<string, string>,
  variantId?: string,
  variant?: DocumentVariant,
): IconConfigV1 {
  const prefix = 'variants.' + variantId;
  const patches = new Map<string, VariantLayerPatch>(Object.entries(variant?.layers ?? {}));
  const monochrome = variant && 'type' in variant && variant.type === 'monochrome';
  const names = new Map<string, string>();
  const groups: Array<NonNullable<IconConfigV1['layerGroups']>[number]> = [];
  const variables = Object.entries(doc.variables ?? {}).map(([name, color]) => ({
    name,
    color: canonicalColor(color),
    bindings: new Array<Binding>(),
  }));
  function color(input: string, binding?: Binding) {
    if (!input.startsWith('$')) {
      return canonicalColor(input);
    }
    const variable = variables.find((item) => item.name === input.slice(1));
    if (!variable) {
      throw new Error(`variables: Unknown color "${input}"`);
    }
    if (binding) {
      variable.bindings.push(binding);
    }
    return variable.color;
  }
  function asset(id: string) {
    const entry = doc.assets?.[id];
    if (!entry || !Object.hasOwn(doc.assets ?? {}, id)) {
      throw new Error(`assets.${id}: Unknown asset`);
    }
    return 'svg' in entry ? entry.svg : entry.src;
  }
  function plate(value: PlateFill | 'transparent' | undefined, design: Design, fallback = false): Plate {
    if (value === undefined) {
      return {};
    }
    if (typeof value === 'string') {
      const c = color(value, { design, fallback: fallback || undefined, slot: 'background' });
      return { background: { colors: [c, c] } };
    }
    if ('asset' in value) {
      return { source: asset(value.asset) };
    }
    if ('hue' in value) {
      return { background: value };
    }
    if ('stops' in value) {
      return {
        background: {
          ...value,
          stops: value.stops.map((stop, index) => ({
            ...stop,
            color: color(stop.color, { design, fallback: fallback || undefined, slot: 'background-stop', index }),
          })),
        },
      };
    }
    return {
      background: {
        colors: [
          color(value[0], { design, fallback: fallback || undefined, slot: 'top' }),
          color(value[1], { design, fallback: fallback || undefined, slot: 'bottom' }),
        ],
      },
    };
  }
  function paint(value: DocumentLayer['fill'], layer: number, design: Design, child?: number): FillSpec | undefined {
    if (value === undefined || value === 'original') {
      return;
    }
    if (value === 'none') {
      return { type: 'none' };
    }
    if (typeof value === 'string') {
      return { type: 'solid', color: color(value, { design, layer, child, slot: 'fill' }) };
    }
    return {
      ...value,
      stops: value.stops.map((s, index) => ({
        ...s,
        color: color(s.color, { design, layer, child, slot: 'stop', index }),
      })),
    };
  }
  function image(
    art: Artwork,
    styles: VariantLayerPatch['styles'],
    layer: number,
    design: Design,
    child?: number,
    original?: string,
  ) {
    const source = art.shape ? shapeSvg(art.shape) : art.source;
    if (!source || (!art.element && !styles)) {
      return source;
    }
    let svg = original ?? sources.get(source) ?? source;
    if (getSourceKind(svg) === 'path') {
      return source;
    } // Syntax-only parsing has no file loader.
    if (svg.startsWith('data:image/svg+xml')) {
      svg = new TextDecoder().decode(decodeDataUrl(svg));
    }
    if (getSourceKind(svg) !== 'svg') {
      throw new Error(`layers.${layer}: Expected SVG artwork`);
    }
    if (art.element && !original) {
      try {
        svg = extractSvgElement(svg, art.element);
      } catch (error) {
        throw new Error(`layers.${layer}.element: ${error instanceof Error ? error.message : String(error)}`, {
          cause: error,
        });
      }
    }
    if (!styles) {
      return svg;
    }
    const fields = listSvgStyles(svg);
    for (const [key, style] of Object.entries(styles).toReversed()) {
      const index = Number(key);
      const field = fields[index];
      if (!field || String(index) !== key) {
        throw new Error(`layers.${layer}.styles.${key}: Unknown style`);
      }
      const v =
        typeof style === 'number'
          ? String(style) + (field.value.endsWith('px') ? 'px' : '')
          : color(style, { design, layer, child, slot: 'svg', index });
      if ((field.property === 'stroke-width') !== (typeof style === 'number')) {
        throw new Error(`layers.${layer}.styles.${key}: Expected ${field.property}`);
      }
      const replacement = field.implicit ? ` ${field.property}="${v}"` : v;
      svg =
        svg.slice(0, field.start) + replacement + svg.slice(field.start + (field.implicit ? 0 : field.value.length));
    }
    return svg;
  }
  const base: Array<LayerSpec> = [],
    dark: Array<LayerSpec> = [],
    mono: Array<Mono> = [],
    keys: Array<Array<string>> = [];
  function identity(node: { id?: string; name?: string }, fallback: string) {
    const id = node.id ?? fallback;
    if (names.has(id)) {
      throw new Error(`layers: Duplicate layer id "${id}"`);
    }
    const name = node.name ?? id;
    names.set(id, name);
    return { name, id };
  }
  function layerPair(node: DocumentLayer, index: number, fallback: string, child?: number) {
    const identityFields = identity(node, fallback);
    const key = 'asset' in node ? node.asset : undefined;
    const source = key ? asset(key) : 'src' in node ? node.src : undefined;
    const art = {
      key,
      source,
      element: node.type === 'vector' ? node.element : undefined,
      shape: node.type === 'path' || node.type === 'rectangle' || node.type === 'ellipse' ? getShape(node) : undefined,
    };
    const normal: ImageLayerSpec = {
      ...identityFields,
      artwork: source || art.shape ? art : undefined,
      src: image(art, node.styles, index, 'default', child),
      layout: layout(node),
      visible: node.visible,
      opacity: node.opacity,
      blendMode: node.blendMode,
      liquidGlass: glass(node.effects?.glass),
      fill: paint(node.fill, index, 'default', child),
    };
    const patch = !monochrome ? patches.get(identityFields.id) : undefined;
    if (!patch) {
      return { normal, night: normal };
    }
    if (patch.shape && (patch.asset || patch.element)) {
      throw new Error(`${prefix}.layers.${identityFields.id}.shape: Choose either a shape or an asset`);
    }
    const nightArt = patch.shape
      ? { shape: patch.shape }
      : patch.asset
        ? { key: patch.asset, source: asset(patch.asset), element: patch.element }
        : patch.element
          ? { ...art, element: patch.element }
          : art;
    const styles = patch.styles;
    let fill = patch.fill === undefined ? normal.fill : paint(patch.fill, index, 'dark', child);
    if (patch.stops) {
      if (fill?.type !== 'gradient') {
        throw new Error(`${prefix}.layers.${identityFields.id}.stops: Expected gradient`);
      }
      const stops = [...fill.stops];
      for (const [k, v] of Object.entries(patch.stops)) {
        const stop = stops[Number(k)];
        if (!stop) {
          throw new Error(`${prefix}.layers.${identityFields.id}.stops.${k}: Unknown stop`);
        }
        stops[Number(k)] = {
          ...stop,
          color: color(v, { design: 'dark', layer: index, child, slot: 'stop', index: Number(k) }),
        };
      }
      fill = { ...fill, stops };
    }
    const night: ImageLayerSpec = {
      ...normal,
      fill,
      artwork: nightArt,
      src:
        patch.asset || patch.element || patch.shape || patch.styles || patch.fill === 'original'
          ? image(
              nightArt,
              styles,
              index,
              'dark',
              child,
              patch.asset || patch.element || patch.shape || patch.fill === 'original' || !node.styles
                ? undefined
                : normal.src,
            )
          : normal.src,
      visible: patch.visible ?? node.visible,
      opacity: patch.opacity ?? node.opacity,
      blendMode: patch.blendMode ?? node.blendMode,
      layout: layout({ ...node, ...patch }),
      liquidGlass: combineGlass(normal.liquidGlass, patch.effects),
    };
    return { normal, night };
  }
  function append(node: DocumentLayer, hidden: boolean, variantHidden: boolean) {
    const index = base.length;
    const { normal, night } = layerPair(node, index, 'layer-' + (index + 1));
    base.push(hidden ? { ...normal, visible: false } : normal);
    dark.push(variantHidden ? { ...night, visible: false } : night);
    const patch = patches.get(normal.id ?? '');
    // Folders flatten into the render stack. Preserve their visibility on the affected
    // children so a saved recipe can re-create the same overrides.
    const fields = overrideKeys(patch ?? {});
    if (hidden !== variantHidden && !fields.includes('visible')) {
      fields.push('visible');
    }
    keys.push(fields);
    const visible = variantHidden ? false : hidden ? (patch?.visible ?? normal.visible ?? true) : patch?.visible;
    mono.push({ visible, layout: layout(patch ?? {}) });
  }
  function visit(node: IconDocument['layers'][number], position: string, hidden = false, variantHidden = false) {
    if (node.type !== 'group') {
      append(node, hidden, variantHidden);
      return;
    }
    const { id, name } = identity(node, 'group-' + position);
    const start = base.length;
    const patch = patches.get(id);
    const composite = node.composite || node.opacity !== undefined || node.blendMode;
    if (
      patch &&
      Object.keys(patch).some((key) => key !== 'visible' && !(composite && !monochrome && key === 'opacity'))
    ) {
      throw new Error(prefix + '.layers.' + id + ': Set this property on a child layer');
    }
    if (composite) {
      const layers = node.layers.map((child, i) => {
        if (child.type === 'group') {
          throw new Error(`layers.${position}: Composite groups can contain only image and shape layers`);
        }
        if (monochrome && patches.has(child.id ?? id + '-' + (i + 1))) {
          throw new Error(prefix + '.layers.' + id + ': Set monochrome visibility on the composite group');
        }
        return layerPair(child, start, id + '-' + (i + 1), i);
      });
      const group = {
        type: 'group' as const,
        id,
        name,
        visible: node.visible,
        opacity: node.opacity,
        blendMode: node.blendMode,
      };
      base.push({ ...group, layers: layers.map((pair) => pair.normal) });
      dark.push({ ...group, ...patch, layers: layers.map((pair) => pair.night) });
      const childKeys = node.layers.flatMap((child, i) =>
        overrideKeys(patches.get(child.id ?? id + '-' + (i + 1)) ?? {}).map((key) => 'layers.' + i + '.' + key),
      );
      keys.push([...Object.keys(patch ?? {}), ...(childKeys.length ? ['layers', ...childKeys] : [])]);
      mono.push({ visible: patch?.visible });
    } else {
      for (const [i, child] of node.layers.entries()) {
        visit(
          child,
          position + '-' + (i + 1),
          hidden || node.visible === false,
          variantHidden || (patch?.visible ?? node.visible) === false,
        );
      }
      groups.push({ name, id, start, count: base.length - start, sharedGlass: node.sharedGlass });
    }
  }
  for (const [i, node] of doc.layers.entries()) {
    visit(node, String(i + 1));
  }
  for (const id of patches.keys()) {
    if (!names.has(id)) {
      throw new Error(prefix + '.layers.' + id + ': Unknown layer id "' + id + '"');
    }
  }
  groups.sort((a, b) => a.start - b.start || b.count - a.count);
  function nameFor(id: string) {
    const name = names.get(id);
    if (!name) {
      throw new Error(`layers: Unknown layer id "${id}"`);
    }
    return name;
  }
  const targets: Partial<Record<TargetName, TargetOverride>> = {};
  for (const key of AllTargets) {
    const target = doc.targets?.[key];
    if (!target) {
      if (doc.targets) {
        targets[key] = { enabled: false };
      }
      continue;
    }
    const { shape, ...settings } = { shape: undefined, ...target };
    targets[key] = { ...settings, enclosure: shape };
  }
  const day = plate(doc.background?.fill, 'default');
  const dayFallback = plate(doc.background?.fallback, 'default', true);
  const surface = variant && 'background' in variant ? variant.background : undefined;
  const night = surface ? plate(surface.fill, 'dark') : day;
  const nightFallback = surface ? plate(surface.fallback, 'dark', true) : dayFallback;
  const ref = (value: IconDocument['favicon']) => value && ('asset' in value ? asset(value.asset) : value.src);
  return {
    schemaVersion: 1,
    documentSchema: doc.$schema,
    fallback: dayFallback.background,
    output: doc.output,
    assetSources: doc.assets && Object.fromEntries(Object.keys(doc.assets).map((key) => [key, asset(key)])),
    recipe: { name: doc.name, background: day.background, layers: base },
    assets: {
      background: day.source,
      fallback: dayFallback.source,
      foregroundLayer: doc.foreground && nameFor(doc.foreground),
      favicon: ref(doc.favicon),
    },
    layerGroups: groups.length ? groups : undefined,
    colorVariables: variables.length ? variables : undefined,
    dark:
      variant && !monochrome
        ? {
            fallback: nightFallback.background,
            recipe: { name: doc.name, background: night.background, layers: dark },
            assets:
              night.source || nightFallback.source
                ? { background: night.source, fallback: nightFallback.source }
                : undefined,
            overrides: { background: !!surface, layers: keys },
          }
        : undefined,
    monoLayers: monochrome ? mono : undefined,
    targets: doc.targets ? targets : undefined,
  };
}
