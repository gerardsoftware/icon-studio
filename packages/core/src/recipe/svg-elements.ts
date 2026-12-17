import { nativeShape } from './native-shape.ts';
import { shapeSvg } from './shapes.ts';
import { MaxLayers } from './schema.ts';
import { listSvgStyles, namespaceIds, readSvgElements } from './svg.ts';
import type { XmlElement } from './svg.ts';

const ShapeNames = new Map([
  ['path', 'Path'],
  ['rect', 'Rectangle'],
  ['circle', 'Circle'],
  ['ellipse', 'Ellipse'],
  ['line', 'Line'],
  ['polygon', 'Polygon'],
  ['polyline', 'Polyline'],
  ['use', 'Instance'],
]);
const Resources = new Set([
  'linearGradient',
  'radialGradient',
  'pattern',
  'marker',
  'clipPath',
  'mask',
  'symbol',
  'filter',
]);
const PaintProperties = new Set(['fill', 'stroke', 'stroke-width']);
const InlinePaint = /(^|;)\s*(fill|stroke|stroke-width)\s*:\s*([^;]+)/gi;
const InheritedValue = /^(?:inherit|unset|revert|var\()/i;
const ResourceReference = /(?:url\(\s*['"]?|\s(?:xlink:)?href\s*=\s*['"])#([^'"\s)]+)/gi;

interface SvgDefinition {
  readonly markup: string;
  readonly start: number;
  readonly end: number;
}

const GeneratedId = /^ic-shape-\d+$/;

function shapeId(element: XmlElement) {
  return element.attributes.find(([key]) => key === 'id')?.[1];
}

/** Index resources and drawable shapes without changing source order or resolving references by index. */
function indexArtwork(content: string) {
  const elements = readSvgElements(content);
  if (typeof elements === 'string') {
    return elements;
  }
  const root = elements[0];
  if (!root || root.name !== 'svg' || /<style\b|<\?xml-stylesheet\b|\bmix-blend-mode\s*[:=]/i.test(content)) {
    return 'Use the complete SVG as an image layer. Stylesheets and blend modes require the full document.';
  }
  const ids = new Set<string>();
  const definitions = new Map<string, SvgDefinition>();
  const shapes: Array<XmlElement> = [];
  const composites = new Set<XmlElement>();
  let skipUntil = 0;
  for (const element of elements) {
    const { name, parent, start, end } = element;
    const id = shapeId(element);
    if (id !== undefined) {
      if (!id || /\s|&/.test(id)) {
        return `Use a nonempty SVG id without whitespace or XML entities. Found "${id}".`;
      }
      if (ids.has(id)) {
        return `Duplicate SVG id "${id}". Assign a unique id to each element.`;
      }
      ids.add(id);
    }
    if (start < skipUntil) {
      continue;
    }
    if (name === 'title' || name === 'desc' || name === 'metadata') {
      skipUntil = end;
      continue;
    }
    if (name === 'defs' && parent === root) {
      continue;
    }
    if (parent?.name === 'defs' || (parent === root && Resources.has(name))) {
      if (id) {
        const wrapper = parent.name === 'defs' ? content.slice(parent.start, parent.openEnd) : '<defs>';
        definitions.set(id, { markup: wrapper + content.slice(start, end) + '</defs>', start, end });
      }
      skipUntil = end;
      continue;
    }
    if (element === root || name === 'g') {
      continue;
    }
    if (!ShapeNames.has(name)) {
      return `Cannot separate <${name}>. Use the complete SVG as an image layer.`;
    }
    // Applying a group's opacity or filter once per child would change pixels where its children overlap.
    for (let node = parent; node; node = node.parent) {
      if (!hasCompositeEffect(node)) {
        continue;
      }
      if (composites.has(node)) {
        return 'Keep these shapes together. Splitting them would apply a shared group effect such as opacity, a mask, or a filter to each shape separately.';
      }
      composites.add(node);
    }
    shapes.push(element);
    skipUntil = end;
  }
  return { ids, definitions, shapes };
}

/** Store independent source frames in one SVG. Placement and effects still belong to the recipe. */
export function groupSvgSources(sources: ReadonlyArray<string>) {
  const parts = sources.map((source, i) => {
    const elements = readSvgElements(source);
    if (typeof elements === 'string') {
      throw new Error(elements);
    }
    const root = elements[0];
    if (!root) {
      throw new Error('Missing SVG root');
    }
    const ids = new Set(elements.map(shapeId).filter((id) => id !== undefined));
    const id = 'part-' + (i + 1);
    const shape = elements[1];
    const outer = source.slice(root.start, root.openEnd);
    const simple =
      elements.length === 2 &&
      shape &&
      ShapeNames.has(shape.name) &&
      !ids.size &&
      root.attributes.every(([key]) => ['viewBox', 'width', 'height', 'xmlns'].includes(key));
    const body = simple
      ? source.slice(shape.start, shape.end).replace('<' + shape.name, `<${shape.name} id="${id}"`)
      : undefined;
    const svg = namespaceIds(source.slice(root.start, root.end), ids, id + '-');
    return { outer, body, nested: `  <g id="${id}">${svg}</g>` };
  });
  // Keep ordinary shapes in one shared coordinate space whenever possible.
  const outer = parts[0]?.outer;
  parts.reverse();
  if (outer && parts.every((part) => part.body && part.outer === outer)) {
    return `${outer}\n  ${parts.map((part) => part.body).join('\n  ')}\n</svg>\n`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" data-icon-studio="sources">\n${parts.map((part) => part.nested).join('\n')}\n</svg>\n`;
}

/** Extract the standalone source, preserving the original viewport and style field order. */
function readGroupSource(svg: string, id: string) {
  const elements = readSvgElements(svg);
  if (typeof elements === 'string') {
    throw new Error(elements);
  }
  const root = elements[0];
  if (!root?.attributes.some(([key, value]) => key === 'data-icon-studio' && value === 'sources')) {
    return;
  }
  const matches = elements.filter((node) => node.parent === root && node.name === 'g' && shapeId(node) === id);
  const parts = elements.filter((node) => node.parent === matches[0]);
  const part = parts[0];
  if (matches.length !== 1 || parts.length !== 1 || part?.name !== 'svg') {
    throw new Error(`Expected a single SVG source in group "${id}".`);
  }
  return svg.slice(part.start, part.end);
}

/** Resolve only existing IDs. Generating them at render time would silently retarget layers after source edits. */
export function extractSvgElement(svg: string, element: string): string {
  if (svg.includes('data-icon-studio')) {
    const part = readGroupSource(svg, element);
    if (part) {
      return part;
    }
  }
  const artwork = indexArtwork(svg);
  if (typeof artwork === 'string') {
    throw new Error(artwork);
  }
  const shape = artwork.shapes.find((item) => shapeId(item) === element);
  if (!shape) {
    const problem = artwork.ids.has(element) ? 'is not an independently drawable shape' : 'was not found';
    throw new Error(`SVG element "${element}" ${problem}. Reference the id of a visible path or shape.`);
  }
  const result = isolateShape(svg, shape, artwork.definitions);
  if (!result) {
    throw new Error(`SVG element "${element}" has a missing or unsupported resource. Check its local references.`);
  }
  return result;
}

function labelFor(element: XmlElement) {
  const attrs = new Map(element.attributes);
  const id = attrs.get('id');
  const label =
    attrs.get('aria-label') ??
    attrs.get('inkscape:label') ??
    attrs.get('data-name') ??
    (id && !GeneratedId.test(id) ? id : undefined);
  return label?.trim().slice(0, 100) || ShapeNames.get(element.name) || 'Group';
}

/** Match fields by the element that supplied the paint, even when siblings have identical colors. */
function styleOrigins(
  node: XmlElement,
  source: ReturnType<typeof listSvgStyles>,
  svg: string,
  copied: ReadonlyArray<SvgDefinition>,
) {
  const paint = shapePaint(node);
  // Isolated resources are appended in reference order, which may differ from the document order.
  const resources = copied.flatMap(({ start, end }) =>
    source.flatMap((field, i) => (field.start >= start && field.start < end ? [i] : [])),
  );
  const fields = listSvgStyles(svg);
  const body = fields.slice(0, fields.length - resources.length).map(({ property }) => {
    const owner = paint.get(property);
    if (owner) {
      return source.findLastIndex(
        (field) => field.property === property && field.start >= owner.start && field.start < owner.openEnd,
      );
    }
    return source.findIndex((field) => field.implicit && field.property === property);
  });
  return [...body, ...resources];
}

/** Convert uploaded artwork to independent layers. Retain only needed SVG resources for complex shapes. */
export function importSvgLayers(content: string, limit = MaxLayers) {
  const art = indexArtwork(content);
  if (typeof art === 'string' || !art.shapes.length || art.shapes.length > limit) {
    return;
  }
  return separateShapes(content, art);
}

/** On an explicit request, report why an SVG must stay together instead of silently importing it as an image. */
export function deconstructSvgLayers(content: string) {
  const art = indexArtwork(content);
  if (typeof art === 'string') {
    throw new Error(art);
  }
  if (art.shapes.length > MaxLayers) {
    throw new Error(
      `This SVG contains ${art.shapes.length} shapes. Simplify it to stay within the ${MaxLayers}-layer limit.`,
    );
  }
  if (art.shapes.length < 2) {
    return;
  }
  const split = separateShapes(content, art, listSvgStyles(content));
  if (!split) {
    throw new Error('Check the SVG for missing definitions or clip paths that depend on the whole image.');
  }
  return split;
}

function separateShapes(
  content: string,
  art: Exclude<ReturnType<typeof indexArtwork>, string>,
  styles?: ReturnType<typeof listSvgStyles>,
) {
  const layers = [];
  const folders = new Map<XmlElement, { name: string; start: number; count: number }>();
  for (const node of art.shapes.toReversed()) {
    for (let parent = node.parent; parent?.name === 'g'; parent = parent.parent) {
      const group = folders.get(parent);
      if (group) {
        group.count++;
      } else {
        folders.set(parent, { name: labelFor(parent), start: layers.length, count: 1 });
      }
    }
    const shape = nativeShape(node);
    const copied: Array<SvgDefinition> = [];
    const svg = shape ? shapeSvg(shape) : isolateShape(content, node, art.definitions, copied);
    if (!svg) {
      return;
    }
    layers.push({ name: labelFor(node), svg, shape, origins: styles && styleOrigins(node, styles, svg, copied) });
  }
  // The file itself is the outer folder. Collapse redundant one-child wrappers.
  const groups = [...folders.values()].filter(
    (group, i, all) =>
      group.count > 1 &&
      group.count < layers.length &&
      !all.slice(0, i).some((g) => g.start === group.start && g.count === group.count),
  );
  return { layers, groups: groups.sort((a, b) => a.start - b.start || b.count - a.count) };
}

/** Keep the imported copy intact apart from assigning missing IDs. Layers are returned front to back. */
export function splitSvgElements(content: string) {
  const artwork = indexArtwork(content);
  if (typeof artwork === 'string' || artwork.shapes.length < 2 || artwork.shapes.length > MaxLayers) {
    return;
  }
  const elements = [];
  const chunks: Array<string> = [];
  let cursor = 0;
  let sequence = 0;
  for (const shape of artwork.shapes) {
    const attrs = new Map(shape.attributes);
    let id = attrs.get('id');
    if (!id) {
      do {
        id = `ic-shape-${++sequence}`;
      } while (artwork.ids.has(id));
      const insert = shape.start + 1 + shape.name.length;
      chunks.push(content.slice(cursor, insert), ` id="${id}"`);
      cursor = insert;
    }
    const name = labelFor(shape);
    const namedShape = attrs.has('id') ? shape : { ...shape, attributes: [['id', id] as const, ...shape.attributes] };
    const svg = isolateShape(content, namedShape, artwork.definitions);
    if (!svg) {
      return;
    }
    elements.push({ id, name, svg });
  }
  chunks.push(content.slice(cursor));
  return { svg: chunks.join(''), elements: elements.reverse() };
}

/** Recover a shared SVG's parts without generating IDs or rewriting the source. */
export function splitAssetSource(svg: string) {
  if (!svg.includes('data-icon-studio')) {
    const split = splitSvgElements(svg);
    return split?.svg === svg ? split.elements : undefined;
  }
  const nodes = readSvgElements(svg);
  if (typeof nodes === 'string') {
    return;
  }
  const root = nodes[0];
  if (!root?.attributes.some(([key, value]) => key === 'data-icon-studio' && value === 'sources')) {
    return;
  }
  const groups = nodes.filter((node) => node.parent === root);
  if (!groups.length || groups.length > MaxLayers) {
    return;
  }
  const parts = [];
  for (const group of groups.reverse()) {
    const id = shapeId(group);
    const children = nodes.filter((node) => node.parent === group);
    const child = children[0];
    if (!id || group.name !== 'g' || child?.name !== 'svg' || children.length !== 1) {
      return;
    }
    parts.push({ id, name: id, svg: svg.slice(child.start, child.end) });
  }
  return parts;
}

export function splitSvgLayers(content: string): ReadonlyArray<{ readonly name: string; readonly svg: string }> {
  return splitSvgElements(content)?.elements ?? [];
}

function hasCompositeEffect(node: XmlElement) {
  return node.attributes.some(([key, value]) => {
    if (key === 'style') {
      return /(?:^|;)\s*(?:opacity|filter|mask)\s*:/i.test(value);
    }
    return key === 'filter' || key === 'mask' || (key === 'opacity' && Number(value) !== 1);
  });
}

/** Inline CSS takes precedence over a presentation attribute on the same element. */
function presentation(node: XmlElement) {
  const style = node.attributes.find(([key]) => key === 'style')?.[1];
  const values = new Map(node.attributes);
  for (const [, , key, value] of (style ?? '').matchAll(InlinePaint)) {
    if (key && value) {
      values.set(key.toLowerCase(), value);
    }
  }
  return values;
}

/** Resolve ordinary presentation attributes and inline styles so each inspector field edits visible paint. */
function shapePaint(shape: XmlElement) {
  const paint = new Map<string, XmlElement>();
  let hasStroke = false;
  for (let node: XmlElement | undefined = shape; node; node = node.parent) {
    for (const [key, value] of presentation(node)) {
      if (PaintProperties.has(key) && !paint.has(key) && !InheritedValue.test(value.trim())) {
        paint.set(key, node);
        if (key === 'stroke') {
          hasStroke = value.trim() !== 'none';
        }
      }
    }
  }
  if (shape.name === 'line') {
    paint.delete('fill');
  }
  if (!hasStroke) {
    paint.delete('stroke-width');
  }
  return paint;
}

function shapeTag(node: XmlElement, paint: ReadonlyMap<string, XmlElement>) {
  const keep = (key: string) => !PaintProperties.has(key) || paint.get(key) === node;
  const active = presentation(node);
  const attributes = node.attributes
    .filter(([key, value]) => keep(key) && active.get(key) === value)
    .map(([key, value]) => {
      const raw =
        key === 'style'
          ? value.replaceAll(InlinePaint, (match, separator: string, property: string) =>
              keep(property.toLowerCase()) ? match : separator,
            )
          : value;
      // Keep quoted url("#id") references intact in inline styles.
      const quote = raw.includes('"') ? "'" : '"';
      return ` ${key}=${quote}${raw}${quote}`;
    });
  return `<${node.name}${attributes.join('')}>`;
}

function isolateShape(
  content: string,
  shape: XmlElement,
  definitions: ReadonlyMap<string, SvgDefinition>,
  copied?: Array<SvgDefinition>,
) {
  const paint = shapePaint(shape);
  const inner = shape.openEnd === shape.end ? `</${shape.name}>` : content.slice(shape.openEnd, shape.end);
  let markup = shapeTag(shape, paint) + inner;
  for (let node = shape.parent; node; node = node.parent) {
    markup = shapeTag(node, paint) + markup + `</${node.name}>`;
  }
  // Follow both url(#paint) and href="#base" transitively. Resources stay in their own defs, never as layers.
  const used = new Set<string>();
  const queue = [markup];
  for (const source of queue) {
    for (const match of source.matchAll(ResourceReference)) {
      const id = match[1];
      if (!id || used.has(id)) {
        continue;
      }
      const definition = definitions.get(id);
      if (!definition || /clipPathUnits\s*=\s*['"]objectBoundingBox/i.test(definition.markup)) {
        return;
      }
      used.add(id);
      copied?.push(definition);
      queue.push(definition.markup);
    }
  }
  return queue.length === 1 ? markup : markup.replace(/<\/svg>$/, () => queue.slice(1).join('') + '</svg>');
}
