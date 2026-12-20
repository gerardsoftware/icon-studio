import type { CanvasKit, Path } from '@open-pencil/canvaskit';
import { parseCSSColor } from '@open-pencil/scene-graph/css';
import { readDrawingElements, svgLocalName } from '#recipe/svg';
import type { XmlElement } from '#recipe/svg';

export type Attributes = Record<string, string | undefined>;
export interface Drawing {
  name: string;
  attrs: Attributes;
  children: Array<Drawing>;
  parent: Drawing | undefined;
}
export interface Size {
  width: number;
  height: number;
}
export interface Box extends Size {
  x: number;
  y: number;
}
export type Keep = <T extends { delete(): void }>(object: T) => T;

function declarations(css: string) {
  const normal: Attributes = {};
  const important: Attributes = {};
  for (const pair of css.split(';')) {
    if (!pair.trim()) {
      continue;
    }
    const colon = pair.indexOf(':');
    if (colon < 0) {
      throw new Error('Invalid SVG style declaration');
    }
    const property = pair.slice(0, colon).trim();
    const value = pair.slice(colon + 1).trim();
    const priority = /\s*!\s*important$/i.exec(value);
    if (priority) {
      important[property] = value.slice(0, priority.index);
    } else {
      normal[property] = value;
    }
  }
  return { normal, important };
}

function stylesheet(svg: string, elements: ReadonlyArray<XmlElement>) {
  return elements
    .filter((e) => svgLocalName(e) === 'style')
    .flatMap((e) => {
      const css =
        svg
          .slice(e.openEnd, e.end)
          .split('</')[0]
          ?.replaceAll(/\/\*[\s\S]*?\*\//g, '')
          .replace('<![CDATA[', '')
          .replace(']]>', '') ?? '';
      return css
        .split('}')
        .filter((rule) => rule.trim())
        .flatMap((rule) => {
          const [selectors = '', body = ''] = rule.split('{');
          const attrs = declarations(body);
          return selectors.split(',').map((value) => {
            const selector = value.trim();
            const parts = selector.split(/\s+/).reverse();
            let rank = 0;
            const tests = parts.map((part) => {
              const tokens = part.match(/^(?:[\w-]+|\*)|[.#][\w-]+/g);
              if (!tokens || tokens.join('') !== part) {
                throw new Error(`Unsupported SVG selector: ${selector}`);
              }
              for (const token of tokens) {
                rank += token.startsWith('#') ? 1_000_000 : token.startsWith('.') ? 1000 : token === '*' ? 0 : 1;
              }
              return (el: XmlElement) =>
                tokens.every((token) => {
                  if (token.startsWith('#')) {
                    return el.attributes.some(([k, v]) => k === 'id' && v === token.slice(1));
                  }
                  if (token.startsWith('.')) {
                    return el.attributes.some(([k, v]) => k === 'class' && v.split(/\s+/).includes(token.slice(1)));
                  }
                  return token === '*' || token === svgLocalName(el);
                });
            });
            function matches(el: XmlElement) {
              let node: XmlElement | undefined = el;
              for (const test of tests) {
                while (node && !test(node)) {
                  if (node === el) {
                    return false;
                  }
                  node = node.parent;
                }
                if (!node) {
                  return false;
                }
                node = node.parent;
              }
              return true;
            }
            return { matches, attrs, rank };
          });
        });
    })
    .sort((a, b) => a.rank - b.rank);
}

export function parseDrawing(svg: string) {
  const elements = readDrawingElements(svg);
  if (typeof elements === 'string') {
    throw new Error(elements);
  }
  const rules = stylesheet(svg, elements);
  const nodes = new Map<XmlElement, Drawing>();
  const ids = new Map<string, Drawing>();
  for (const el of elements) {
    const attrs: Attributes = Object.fromEntries(el.attributes);
    // Rules are ordered by specificity and source order within each priority.
    const important: Attributes = {};
    for (const rule of rules) {
      if (rule.matches(el)) {
        Object.assign(attrs, rule.attrs.normal);
        Object.assign(important, rule.attrs.important);
      }
    }
    if (attrs.style) {
      const inline = declarations(attrs.style);
      Object.assign(attrs, inline.normal);
      Object.assign(important, inline.important);
    }
    Object.assign(attrs, important);
    const parent = el.parent && nodes.get(el.parent);
    const node: Drawing = { name: svgLocalName(el), attrs, children: [], parent };
    parent?.children.push(node);
    nodes.set(el, node);
    if (attrs.id) {
      ids.set(attrs.id, node);
    }
  }
  const root = nodes.values().next().value;
  if (!root) {
    throw new Error('Missing SVG root');
  }
  function resolve(reference: string | undefined, expected?: string) {
    const id = reference?.trim().match(/^(?:url\(\s*["']?#([^"')]+)["']?\s*\)|#(.+))$/);
    const node = ids.get(id?.[1] ?? id?.[2] ?? '');
    if (!node || (expected && node.name !== expected)) {
      throw new Error(`Unsupported SVG reference: ${reference}`);
    }
    return node;
  }
  return { root, resolve };
}
export type Resolve = ReturnType<typeof parseDrawing>['resolve'];

// Inside the SVG viewport, CSS absolute lengths use 96 user units per inch.
const UnitsInPixels = new Map([
  ['', 1],
  ['px', 1],
  ['in', 96],
  ['pt', 96 / 72],
  ['pc', 16],
  ['cm', 96 / 2.54],
  ['mm', 96 / 25.4],
  ['q', 96 / 101.6],
]);

export function length(value: string | undefined, base = 1, fallback = 0) {
  if (value === undefined) {
    return fallback;
  }
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z]*|%)$/i.exec(value.trim());
  const unit = match?.[2]?.toLowerCase() ?? '';
  const factor = unit === '%' ? base / 100 : UnitsInPixels.get(unit);
  const n = Number(match?.[1]);
  if (!Number.isFinite(n) || factor === undefined) {
    throw new Error(`Unsupported SVG length: ${value}`);
  }
  return n * factor;
}

export function numbers(value = '', percentageBase = 1) {
  if (!value.trim()) {
    return [];
  }
  return value
    .trim()
    .split(/[\s,]+/)
    .map((v) => length(v, percentageBase));
}

function explicitColor(value?: string) {
  const paint = value?.trim();
  if (!paint || /^(?:inherit|unset|currentcolor)$/i.test(paint)) {
    return undefined;
  }
  return paint.toLowerCase() === 'initial' ? 'black' : paint;
}

// Stops and filter primitives inherit through the definition, independently of the painted shape.
export function currentColor(node: Drawing) {
  for (let element: Drawing | undefined = node; element; element = element.parent) {
    const value = explicitColor(element.attrs.color);
    if (value) {
      return value;
    }
  }
  return 'black';
}

export function color(ck: CanvasKit, value: string, opacity = 1) {
  if (value.toLowerCase() === 'transparent') {
    return ck.TRANSPARENT;
  }
  const c = parseCSSColor(value);
  if (!c) {
    throw new Error(`Unsupported SVG color: ${value}`);
  }
  return ck.Color4f(c.r, c.g, c.b, c.a * opacity);
}

export function transform(ck: CanvasKit, value = '') {
  const m = ck.Matrix;
  let matrix = m.identity();
  if (value === 'none') {
    return matrix;
  }
  const rest = value.replaceAll(/(\w+)\(([^()]*)\)/g, (_, name: string, params: string) => {
    const [a = 0, b, c = 0, d = 0, e = 0, f = 0] = numbers(params);
    const angle = (a * Math.PI) / 180;
    let next;
    switch (name) {
      case 'matrix':
        next = [a, c, e, b ?? 0, d, f, 0, 0, 1];
        break;
      case 'rotate':
        next = m.rotated(angle, b ?? 0, c);
        break;
      case 'scale':
        next = m.scaled(a, b ?? a);
        break;
      case 'translate':
        next = m.translated(a, b ?? 0);
        break;
      case 'skewX':
        next = m.skewed(Math.tan(angle), 0);
        break;
      case 'skewY':
        next = m.skewed(0, Math.tan(angle));
        break;
      default:
        throw new Error(`Unsupported SVG transform: ${name}`);
    }
    matrix = m.multiply(matrix, next);
    return '';
  });
  if (rest.replaceAll(/[\s,]/g, '')) {
    throw new Error(`Invalid SVG transform: ${value}`);
  }
  return matrix;
}

export function shape(ck: CanvasKit, node: Drawing, size: Size): Path {
  const { attrs: a, name } = node;
  if (name === 'path' && a.d) {
    const path = ck.Path.MakeFromSVGString(a.d);
    if (!path) {
      throw new Error('Invalid SVG path');
    }
    return path;
  }
  const x = (v?: string) => length(v, size.width);
  const y = (v?: string) => length(v, size.height);
  const builder = new ck.PathBuilder();
  try {
    switch (name) {
      case 'path':
        break;
      case 'rect': {
        const rect = ck.XYWHRect(x(a.x), y(a.y), x(a.width), y(a.height));
        builder.addRRect(ck.RRectXY(rect, x(a.rx ?? a.ry), y(a.ry ?? a.rx)));
        break;
      }
      case 'line':
        builder.moveTo(x(a.x1), y(a.y1)).lineTo(x(a.x2), y(a.y2));
        break;
      case 'circle':
        builder.addCircle(x(a.cx), y(a.cy), length(a.r, Math.hypot(size.width, size.height) / Math.SQRT2));
        break;
      case 'ellipse':
        builder.addOval(ck.XYWHRect(x(a.cx) - x(a.rx), y(a.cy) - y(a.ry), 2 * x(a.rx), 2 * y(a.ry)));
        break;
      case 'polygon':
      case 'polyline': {
        const points = numbers(a.points);
        if (points.length % 2) {
          throw new Error('Invalid SVG points');
        }
        builder.addPolygon(points, name === 'polygon');
        break;
      }
      default:
        throw new Error(`Unsupported SVG element <${name}>`);
    }
    return builder.detach();
  } finally {
    builder.delete();
  }
}

export interface ResolvedPaint {
  name: string;
  attrs: Attributes;
  content: Drawing;
}

export function resolvePaint(resolve: Resolve, value: string): ResolvedPaint {
  const node = resolve(value);
  const allowed = node.name === 'pattern' ? ['pattern'] : ['linearGradient', 'radialGradient'];
  const attrs: Attributes = {};
  let content = node;
  const seen = new Set<Drawing>();
  let current: Drawing | undefined = node;
  while (current) {
    if (seen.has(current)) {
      throw new Error('Circular SVG paint reference');
    }
    seen.add(current);
    if (!allowed.includes(current.name)) {
      throw new Error(`Unsupported SVG paint <${current.name}>`);
    }
    for (const [key, value] of Object.entries(current.attrs)) {
      attrs[key] ??= value;
    }
    if (!content.children.length) {
      content = current;
    }
    const href: string | undefined = current.attrs.href ?? current.attrs['xlink:href'];
    current = href ? resolve(href) : undefined;
  }
  if (node.name !== 'pattern') {
    // Borrowed stops inherit the referencing gradient's resolved color.
    attrs.color = explicitColor(attrs.color) ?? currentColor(node);
  }
  return { name: node.name, attrs, content };
}

export function gradient(
  ck: CanvasKit,
  { name, attrs, content }: ResolvedPaint,
  box: Box,
  size: Size,
  device?: Array<number>,
) {
  const colors = [];
  const positions: Array<number> = [];
  for (const stop of content.children) {
    if (stop.name !== 'stop') {
      continue;
    }
    const a = stop.attrs;
    const value = a['stop-color']?.trim() ?? 'black';
    const paint = value.toLowerCase() === 'currentcolor' ? (explicitColor(a.color) ?? attrs.color ?? 'black') : value;
    colors.push(color(ck, paint, length(a['stop-opacity'], 1, 1)));
    positions.push(Math.min(1, Math.max(positions.at(-1) ?? 0, length(a.offset))));
  }
  if (colors.length < 2) {
    return ck.Shader.MakeColor(colors[0] ?? ck.TRANSPARENT, ck.ColorSpace.SRGB);
  }
  const user = attrs.gradientUnits === 'userSpaceOnUse';
  const w = user ? size.width : 1,
    h = user ? size.height : 1;
  const matrix = transform(ck, attrs.gradientTransform);
  const placement = user
    ? matrix
    : ck.Matrix.multiply(ck.Matrix.translated(box.x, box.y), ck.Matrix.scaled(box.width, box.height), matrix);
  const local = device ? ck.Matrix.multiply(device, placement) : placement;
  const mode =
    attrs.spreadMethod === 'repeat'
      ? ck.TileMode.Repeat
      : attrs.spreadMethod === 'reflect'
        ? ck.TileMode.Mirror
        : ck.TileMode.Clamp;
  if (name === 'linearGradient') {
    return ck.Shader.MakeLinearGradient(
      [length(attrs.x1, w), length(attrs.y1, h)],
      [length(attrs.x2, w, w), length(attrs.y2, h)],
      colors,
      positions,
      mode,
      local,
    );
  }
  const cx = length(attrs.cx, w, w / 2),
    cy = length(attrs.cy, h, h / 2);
  const r = Math.hypot(w, h) / Math.SQRT2;
  return ck.Shader.MakeTwoPointConicalGradient(
    [length(attrs.fx, w, cx), length(attrs.fy, h, cy)],
    length(attrs.fr, r),
    [cx, cy],
    length(attrs.r, r, r / 2),
    colors,
    positions,
    mode,
    local,
  );
}
