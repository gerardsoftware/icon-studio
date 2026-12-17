// Only the document writer embeds files. Editing and rendering keep cheap references to the source.
import { IconDocumentVersion, omitUndefined } from './document-schema.ts';
import type { VariantLayerPatch, DocumentGroup, DocumentLayer, IconDocument, PlateFill } from './document-schema.ts';
import type { BackgroundSpec, GlassSpec, IconConfigV1, ImageLayerSpec, TargetName } from './schema.ts';
import { AllTargets, getSourceKind } from './schema.ts';
import { canonicalColor } from './color.ts';
import { shapeSvg } from './shapes.ts';
import { extractSvgElement } from './svg-elements.ts';
import { listSvgStyles } from './svg.ts';
import { decodeDataUrl } from './encoding.ts';

type Binding = NonNullable<IconConfigV1['colorVariables']>[number]['bindings'][number];
type Design = Binding['design'];
type Asset = NonNullable<IconDocument['assets']>[string];
type Target = NonNullable<NonNullable<IconDocument['targets']>[TargetName]>;

// Transform arithmetic can leave a centered layer a fraction of a trillionth of a pixel off center.
function offset(value: number | undefined, inherited = 0) {
  if (value === undefined || value === 0 || Math.abs(value) >= 1e-10) {
    return value;
  }
  return Math.abs(inherited) < 1e-10 ? undefined : 0;
}

function compactToggle(toggle: GlassSpec['shadow']) {
  if (toggle?.enabled === undefined) {
    return toggle;
  }
  if (toggle.value === undefined) {
    return toggle.enabled;
  }
  return toggle.enabled ? toggle.value : toggle;
}

function effect(value?: GlassSpec) {
  if (!value) {
    return;
  }
  if (value.enabled !== undefined && Object.keys(value).length === 1) {
    return { glass: value.enabled };
  }
  const { blur, shadow, translucency, refraction, ...rest } = value;
  return {
    glass: {
      ...rest,
      blur: compactToggle(blur),
      shadow: compactToggle(shadow),
      translucency: compactToggle(translucency),
      refraction: refraction?.enabled,
    },
  };
}

function pickGlass(glass: GlassSpec | undefined, keys: ReadonlySet<string>): GlassSpec | undefined {
  if (!glass) {
    return;
  }
  const result: Record<string, GlassSpec[keyof GlassSpec]> = {};
  for (const [name, value] of Object.entries(glass)) {
    const path = 'liquidGlass.' + name;
    if (keys.has(path)) {
      result[name] = value;
    } else if (value && typeof value === 'object') {
      const entries = Object.entries(value).filter(([field]) => keys.has(path + '.' + field));
      if (entries.length) {
        result[name] = Object.fromEntries(entries);
      }
    }
  }
  return Object.keys(result).length ? result : undefined;
}

function markup(value: string) {
  return value.startsWith('data:image/svg+xml') ? new TextDecoder().decode(decodeDataUrl(value)) : value;
}

/** Write an Icon Studio document. Provide an embedding function for portable downloads and browser saves. */
export function writeDocument(config: IconConfigV1, embed: (src: string) => string = (src) => src): IconDocument {
  const assets = new Map<string, Asset>();
  const ids = new Map<string, string>();
  const names = new Map<string, string>();
  const originalKeys = new Map(Object.entries(config.assetSources ?? {}).map(([key, src]) => [src, key]));
  const variables = config.colorVariables ?? [];
  let localBindings: IconConfigV1['colorVariables'];
  function reference(src: string, key?: string) {
    const content = markup(embed(src));
    const existing = ids.get(content);
    if (existing) {
      return existing;
    }
    const stem =
      originalKeys.get(src) ??
      key ??
      (getSourceKind(src) === 'path'
        ? src
            .split('/')
            .at(-1)
            ?.replace(/\.[^.]+$/, '')
            .replaceAll(/[^A-Za-z0-9_-]/g, '-')
        : undefined);
    const base = stem || 'asset';
    let id = base;
    for (let i = 2; assets.has(id); i++) {
      id = base + '-' + i;
    }
    ids.set(content, id);
    assets.set(id, getSourceKind(content) === 'svg' ? { svg: content } : { src: content });
    return id;
  }
  function color(
    value: string,
    design: Design,
    slot: Binding['slot'],
    layer?: number,
    index?: number,
    child?: number,
    fallback = false,
  ) {
    const variable = (design === 'default' ? variables : localBindings)?.find((v) =>
      v.bindings.some(
        (b) =>
          !!b.fallback === fallback &&
          b.design === design &&
          b.slot === slot &&
          b.layer === layer &&
          b.index === index &&
          b.child === child,
      ),
    );
    return variable ? '$' + variable.name : canonicalColor(value);
  }
  function plate(
    background: BackgroundSpec | undefined,
    src: string | undefined,
    design: Design,
    fallback = false,
  ): PlateFill | undefined {
    if (src) {
      return { asset: reference(src) };
    }
    if (!background || 'hue' in background) {
      return background;
    }
    function paint(value: string, slot: Binding['slot'], index?: number) {
      return color(value, design, slot, undefined, index, undefined, fallback);
    }
    if ('stops' in background) {
      return {
        ...background,
        stops: background.stops.map((stop, index) => ({
          ...stop,
          color: paint(stop.color, 'background-stop', index),
        })),
      };
    }
    const [a, b] = background.colors;
    const top = paint(a, 'top');
    const bottom = paint(b, 'bottom');
    return top === bottom && !top.startsWith('$') ? paint(a, 'background') : [top, bottom];
  }
  function fill(layer: ImageLayerSpec, index: number, design: Design, child?: number) {
    const paint = layer.fill;
    if (!paint) {
      return;
    }
    if (paint.type === 'none') {
      return 'none';
    }
    if (paint.type === 'solid') {
      return color(paint.color, design, 'fill', index, undefined, child);
    }
    return {
      ...paint,
      stops: paint.stops.map((stop, i) => ({ ...stop, color: color(stop.color, design, 'stop', index, i, child) })),
    };
  }
  function stylePatch(
    layer: ImageLayerSpec,
    index: number,
    design: Design,
    child?: number,
    keys?: ReadonlySet<string>,
  ) {
    if (!layer.src) {
      return;
    }
    const actual = markup(embed(layer.src));
    if (getSourceKind(actual) !== 'svg') {
      return;
    }
    const art = layer.artwork;
    let source = art?.shape ? shapeSvg(art.shape) : markup(embed(art?.source ?? layer.src));
    if (getSourceKind(source) === 'path') {
      return;
    }
    if (art?.element) {
      source = extractSvgElement(source, art.element);
    }
    const original = listSvgStyles(source);
    const entries: Record<string, string | number> = {};
    for (const [i, field] of listSvgStyles(actual).entries()) {
      const value = color(field.value, design, 'svg', index, i, child);
      if (keys ? !keys.has('svg.' + i) : original[i]?.value === value) {
        continue;
      }
      entries[i] = field.property === 'stroke-width' ? Number.parseFloat(value) : value;
    }
    return Object.keys(entries).length ? entries : undefined;
  }
  function layerPatch(
    layer: ImageLayerSpec,
    index: number,
    keys: ReadonlySet<string>,
    child?: number,
  ): VariantLayerPatch | undefined {
    if (!keys.size) {
      return;
    }
    const original = config.recipe.layers?.[index];
    const layout = original?.type === 'group' ? original.layers?.[child ?? 0]?.layout : original?.layout;
    const art = layer.artwork;
    const stops: Record<string, string> = {};
    if (layer.fill?.type === 'gradient') {
      for (const [i, stop] of layer.fill.stops.entries()) {
        if (keys.has('stop.' + i)) {
          stops[i] = color(stop.color, 'dark', 'stop', index, i, child);
        }
      }
    }
    const src = art?.source ?? layer.src;
    return {
      shape: keys.has('src') ? art?.shape : undefined,
      asset: keys.has('src') && !art?.shape && src ? reference(src, art?.key) : undefined,
      element: keys.has('src') ? art?.element : undefined,
      styles: stylePatch(layer, index, 'dark', child, keys),
      visible: keys.has('visible') ? (layer.visible ?? true) : undefined,
      opacity: keys.has('opacity') ? (layer.opacity ?? 100) : undefined,
      blendMode: keys.has('blendMode') ? (layer.blendMode ?? 'normal') : undefined,
      rotation: keys.has('layout.rotation') ? (layer.layout?.rotation ?? 0) : undefined,
      scale: keys.has('layout.scale') ? (layer.layout?.scale ?? 100) : undefined,
      x: keys.has('layout.x') ? offset(layer.layout?.x ?? 0, layout?.x) : undefined,
      y: keys.has('layout.y') ? offset(layer.layout?.y ?? 0, layout?.y) : undefined,
      fill: keys.has('fill') ? (fill(layer, index, 'dark', child) ?? 'original') : undefined,
      stops: Object.keys(stops).length ? stops : undefined,
      effects: effect(pickGlass(layer.liquidGlass, keys)),
    };
  }
  function image(layer: ImageLayerSpec, index: number, id: string, child?: number): DocumentLayer {
    if (layer.name) {
      names.set(layer.name, id);
    }

    const props = {
      id,
      name: layer.name,
      ...layer.layout,
      x: offset(layer.layout?.x),
      y: offset(layer.layout?.y),
      visible: layer.visible,
      opacity: layer.opacity,
      blendMode: layer.blendMode,
      fill: fill(layer, index, 'default', child),
      styles: stylePatch(layer, index, 'default', child),
      effects: effect(layer.liquidGlass),
    };
    const art = layer.artwork;
    if (art?.shape) {
      return { ...art.shape, ...props };
    }
    const source = art?.source ?? layer.src;
    if (!source) {
      return { type: 'fill', ...props, fill: props.fill ?? 'none' };
    }
    const asset = reference(source, art?.key);
    if (art?.element) {
      return { type: 'vector', ...props, asset, element: art.element };
    }
    return { type: 'image', ...props, asset };
  }
  const base = config.recipe.layers ?? [];
  const entries = base.map((layer, i) => {
    const id = layer.id ?? 'layer-' + (i + 1);

    if (layer.type !== 'group') {
      return image(layer, i, id);
    }
    if (layer.name) {
      names.set(layer.name, id);
    }
    const children = layer.layers?.map((child, j) => image(child, i, child.id ?? id + '-' + (j + 1), j)) ?? [];
    const group: DocumentGroup = {
      id,
      name: layer.name,
      type: 'group',
      composite: true,
      layers: children,
      visible: layer.visible,
      opacity: layer.opacity,
      blendMode: layer.blendMode,
    };
    return group;
  });
  const layers = groupLayers(entries, config.layerGroups, (id, name, children, sharedGlass): DocumentGroup => ({
    id,
    name,
    type: 'group',
    sharedGlass,
    layers: children,
  }));
  const targets: Partial<Record<TargetName, Target>> = {};
  for (const key of AllTargets) {
    const target = config.targets?.[key];
    if (!target) {
      if (config.targets && Object.keys(config.targets).length) {
        targets[key] = {};
      }
      continue;
    }
    if (target.enabled === false && Object.keys(target).length === 1) {
      continue;
    }
    const { enabled, padding, foregroundScale, variant, enclosure } = target;
    const geometry = { enabled, padding, foregroundScale };
    const shape = enclosure === 'transparent' ? undefined : enclosure;
    switch (key) {
      case 'pwa':
        targets[key] = {
          ...geometry,
          shape,
          standard: target.standard,
          maskable: target.maskable,
          appleTouch: target.appleTouch,
          manifest: config.targets?.pwa?.manifest,
        };
        break;
      case 'android':
        targets[key] = { ...geometry, variant, monochrome: target.monochrome };
        break;
      case 'ios':
        targets[key] = { ...geometry, variant, dark: target.dark };
        break;
      case 'macos':
        targets[key] = { ...geometry, variant, shape, dark: target.dark };
        break;
      default:
        targets[key] = { ...geometry, variant, shape };
    }
  }
  const day = plate(config.recipe.background, config.assets?.background, 'default');
  const dayFallback = plate(config.fallback, config.assets?.fallback, 'default', true);
  function writeVariant(entry: NonNullable<IconConfigV1['variants']>[string]) {
    localBindings = entry.bindings;
    const { design, name } = entry;
    const patches = new Map<string, VariantLayerPatch>();
    for (const [i, layer] of base.entries()) {
      const id = layer.id ?? 'layer-' + (i + 1);
      if (entry.type === 'monochrome') {
        const mono = entry.monoLayers?.[i];
        if (mono && (mono.visible !== undefined || mono.layout)) {
          const layout = layer.type === 'group' ? undefined : layer.layout;
          patches.set(id, {
            visible: mono.visible,
            ...mono.layout,
            x: offset(mono.layout?.x, layout?.x),
            y: offset(mono.layout?.y, layout?.y),
          });
        }
        continue;
      }
      const current = design?.recipe.layers?.[i];
      const keys = new Set(design?.overrides?.layers[i]);
      if (!current || !keys.size) {
        continue;
      }
      if (current.type !== 'group') {
        const patch = layerPatch(current, i, keys);
        if (patch) {
          patches.set(id, patch);
        }
        continue;
      }
      if (keys.has('visible') || keys.has('opacity')) {
        patches.set(id, {
          visible: keys.has('visible') ? current.visible : undefined,
          opacity: keys.has('opacity') ? current.opacity : undefined,
        });
      }
      for (const [j, child] of (current.layers ?? []).entries()) {
        const prefix = 'layers.' + j + '.';
        const fields = new Set<string>();
        for (const key of keys) {
          if (key.startsWith(prefix)) {
            fields.add(key.slice(prefix.length));
          }
        }
        const original = layer.type === 'group' ? layer.layers?.[j] : undefined;
        if (original?.src !== child.src && ![...fields].some((key) => key.startsWith('svg.'))) {
          fields.add('src');
        }
        const patch = layerPatch(child, i, fields, j);
        if (patch) {
          patches.set(original?.id ?? id + '-' + (j + 1), patch);
        }
      }
    }
    const overrides = patches.size ? Object.fromEntries(patches) : undefined;
    if (entry.type === 'monochrome') {
      return { name, type: entry.type, layers: overrides };
    }
    const custom = design && design.overrides?.background !== false;
    const surface = custom ? plate(design.recipe.background, design.assets?.background, 'dark') : undefined;
    const background =
      surface && design
        ? { fill: surface, fallback: plate(design.fallback, design.assets?.fallback, 'dark', true) }
        : undefined;
    return { name, background, layers: overrides };
  }
  const variants = Object.entries(config.variants ?? {}).map(([id, entry]) => [id, writeVariant(entry)] as const);
  const favicon = config.assets?.favicon ? { asset: reference(config.assets.favicon) } : undefined;
  return omitUndefined<IconDocument>({
    $schema: config.documentSchema,
    $version: IconDocumentVersion,
    output: config.output,
    name: config.recipe.name,
    variables: variables.length
      ? Object.fromEntries(variables.map((v) => [v.name, canonicalColor(v.color)]))
      : undefined,
    assets: assets.size ? Object.fromEntries(assets) : undefined,
    background: day ? { fill: day, fallback: dayFallback } : undefined,
    layers,
    variants: variants.length ? Object.fromEntries(variants) : undefined,
    foreground: config.assets?.foregroundLayer ? names.get(config.assets.foregroundLayer) : undefined,
    favicon,
    targets: config.targets && Object.keys(config.targets).length ? targets : undefined,
  });
}

/** Restore Studio's flat editing ranges for both JSON and validation paths. */
export function groupLayers<T>(
  entries: ReadonlyArray<T>,
  groups: IconConfigV1['layerGroups'],
  makeGroup: (id: string, name: string, children: ReadonlyArray<T>, sharedGlass?: boolean) => T,
): ReadonlyArray<T> {
  if (!groups?.length) {
    return entries;
  }
  // Visit parents before children. Each folder consumes its range once, even for shared start indices.
  const folders = groups.toSorted((a, b) => a.start - b.start || b.count - a.count);
  let cursor = 0;
  function visit(start: number, end: number) {
    const result: Array<T> = [];
    for (let i = start; i < end;) {
      const folder = folders[cursor];
      if (folder?.start === i) {
        cursor++;
        const id = folder.id ?? 'group-' + cursor;
        const children = visit(i, i + folder.count);
        result.push(makeGroup(id, folder.name, children, folder.sharedGlass));
        i += folder.count;
      } else {
        const entry = entries[i++];
        if (entry) {
          result.push(entry);
        }
      }
    }
    return result;
  }
  return visit(0, entries.length);
}
