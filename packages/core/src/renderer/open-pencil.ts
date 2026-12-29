import { ensureSvgDimensions, readDrawingElements, readSvgSize } from '#recipe/svg';
import type { XmlElement } from '#recipe/svg';

/** Vector artwork ready to draw without clipping what it paints past its own edges. */
export interface PreparedVector {
  /** A standalone SVG: the original, or OpenPencil's export of it with room for its overflow. */
  readonly svg: string;
  /**
   * Room added on each edge, as a fraction of the original natural size on that axis: `0.05` makes the
   * SVG 110% as wide and as tall, with the original box centered. Zero when the SVG is unchanged.
   */
  readonly padding: number;
}

// Resolution, selection, and every preview frame can request the same source.
const PreparedVectors = new Map<string, Promise<PreparedVector>>();
const MaxPreparedVectors = 32;

export function prepareVector(svg: string): Promise<PreparedVector> {
  const known = PreparedVectors.get(svg);
  if (known) {
    PreparedVectors.delete(svg);
    PreparedVectors.set(svg, known);
    return known;
  }
  const pending = expandVector(svg).catch((error: unknown) => {
    if (PreparedVectors.get(svg) === pending) {
      PreparedVectors.delete(svg);
    }
    throw error;
  });
  PreparedVectors.set(svg, pending);
  if (PreparedVectors.size > MaxPreparedVectors) {
    const oldest = PreparedVectors.keys().next();
    if (!oldest.done) {
      PreparedVectors.delete(oldest.value);
    }
  }
  return pending;
}

/**
 * Expands a validated SVG so strokes, caps, and joins that paint past its viewport survive.
 *
 * OpenPencil imports the SVG into a scene graph, measures what it draws with the imported frame's
 * clipping turned off, and exports the scene again on a uniformly padded, transparent canvas. The
 * original box keeps its coordinates: an original point (x, y) lands at (x + padding × width,
 * y + padding × height). Clip paths still clip. An SVG that draws nothing past its edges, clips at
 * its root, or uses features OpenPencil cannot export faithfully is returned unchanged.
 */
async function expandVector(svg: string): Promise<PreparedVector> {
  const unchanged = { svg, padding: 0 };
  const natural = readSvgSize(svg);
  const elements = readDrawingElements(svg);
  if (natural.width <= 0 || natural.height <= 0 || typeof elements === 'string') {
    return unchanged;
  }
  // The scene can measure a generated outline as a solid stroke even when its SVG export
  // would lose a dash pattern or mask. Keep the original markup for those shapes.
  const rootAttributes = new Map(elements[0]?.attributes);
  const preserve = rootAttributes.get('data-icon-studio') === 'shape' && !rootAttributes.has('overflow');
  if (!preserve && !canImportElements(elements)) {
    return unchanged;
  }
  if (await fitsViewport(elements)) {
    return unchanged;
  }

  const engine = await importEngine();
  const scale = WorkingSize / Math.max(natural.width, natural.height);
  const data = engine.prepareSVGImport(svg, {
    fit: { width: natural.width * scale, height: natural.height * scale },
  });
  // OpenPencil sizes the frame from the root attributes without units, so its proportions must match.
  if (!data?.sized || !isClose(data.width / data.height, natural.width / natural.height)) {
    return unchanged;
  }

  const graph = new engine.SceneGraph();
  const pageId = graph.getPages()[0]?.id;
  const frame = pageId && engine.createSVGNodesFromImport(graph, pageId, data, { transparentFrame: true });
  if (!pageId || !frame || (!preserve && !keepFillRules(engine, graph))) {
    return unchanged;
  }
  graph.updateNode(frame.id, { clipsContent: false });

  const padding = measurePadding(engine.exportBounds(graph, [frame.id]), frame);
  if (!Number.isFinite(padding) || padding === 0) {
    return unchanged;
  }

  const grow = 1 + 2 * padding;
  if (preserve) {
    const width = natural.width * grow;
    const height = natural.height * grow;
    const source = ensureSvgDimensions(svg).replace('<svg', '<svg overflow="visible"');
    return {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-natural.width * padding} ${-natural.height * padding} ${width} ${height}">${source}</svg>`,
      padding,
    };
  }

  // Grow the frame around its layers so the export's bounds are exactly the padded box.
  const offset = { x: frame.width * padding, y: frame.height * padding };
  for (const child of graph.getChildren(frame.id)) {
    graph.updateNode(child.id, { x: child.x + offset.x, y: child.y + offset.y });
  }
  const box = { width: frame.width + 2 * offset.x, height: frame.height + 2 * offset.y };
  graph.updateNode(frame.id, box);

  const exported = engine.renderNodesToSVG(graph, pageId, [frame.id], { xmlDeclaration: false });
  const root = exported === null ? null : RootTag.exec(exported);
  if (exported === null || root === null) {
    return unchanged;
  }
  const open =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
    `width="${format(natural.width * grow)}" height="${format(natural.height * grow)}" ` +
    `viewBox="0 0 ${format(box.width)} ${format(box.height)}">`;
  return { svg: open + exported.slice(root[0].length), padding };
}

/**
 * An unstroked fill inside its viewBox needs no expansion. Measure simple shapes with
 * OpenPencil geometry alone so validation can skip loading the scene importer and exporter.
 * Leave transforms, inherited strokes, references and unresolved lengths to the full scene.
 */
async function fitsViewport(elements: ReadonlyArray<XmlElement>) {
  const root = elements[0];
  if (!root) {
    return false;
  }
  const [{ parseSVGPathData, parseSVGViewBoxValue }, { computeAccurateBounds }] = await Promise.all([
    import('@open-pencil/scene-graph/parse-path'),
    import('@open-pencil/scene-graph/geometry'),
  ]);
  const box = parseSVGViewBoxValue(new Map(root.attributes).get('viewBox'));
  if (!box) {
    return false;
  }
  for (const element of elements) {
    const attrs = new Map(element.attributes);
    if (
      attrs.has('transform') ||
      attrs.has('style') ||
      (attrs.has('stroke') &&
        attrs.get('stroke') !== 'none' &&
        (element === root || element.name === 'g' || attrs.get('stroke-width') !== '0'))
    ) {
      return false;
    }
    if (
      element === root ||
      element.name === 'g' ||
      element.name === 'defs' ||
      element.name === 'linearGradient' ||
      element.name === 'radialGradient' ||
      element.name === 'stop'
    ) {
      continue;
    }
    let bounds;
    switch (element.name) {
      case 'path': {
        const parsed = parseSVGPathData(attrs.get('d') ?? '', 'NONZERO', { includeOpenRegions: true });
        if (!parsed.ok) {
          return false;
        }
        bounds = computeAccurateBounds(parsed.network);
        break;
      }
      case 'circle':
      case 'ellipse': {
        const rx = Number(attrs.get(element.name === 'circle' ? 'r' : 'rx'));
        const ry = Number(attrs.get(element.name === 'circle' ? 'r' : 'ry'));
        bounds = {
          x: Number(attrs.get('cx') ?? 0) - rx,
          y: Number(attrs.get('cy') ?? 0) - ry,
          width: 2 * rx,
          height: 2 * ry,
        };
        break;
      }
      case 'rect': {
        bounds = {
          x: Number(attrs.get('x') ?? 0),
          y: Number(attrs.get('y') ?? 0),
          width: Number(attrs.get('width')),
          height: Number(attrs.get('height')),
        };
        break;
      }
      default:
        return false;
    }
    if (!(
      bounds.x >= box.x &&
      bounds.y >= box.y &&
      bounds.width >= 0 &&
      bounds.height >= 0 &&
      bounds.x + bounds.width <= box.x + box.width &&
      bounds.y + bounds.height <= box.y + box.height
    )) {
      return false;
    }
  }
  return true;
}

/** The longest edge OpenPencil works at, so the export's two-decimal rounding stays far below a pixel. */
const WorkingSize = 1024;
/** Padding rounds up to this many steps per unit, so the padded box always holds the overflow. */
const PaddingSteps = 10_000;
/** Overflow below this fraction of the size is floating-point noise, not paint. */
const OverflowTolerance = 1e-6;
const RootTag = /^<svg\b[^>]*>/;

type Engine = Awaited<ReturnType<typeof importEngine>>;
type SceneGraph = InstanceType<Engine['SceneGraph']>;
type Bounds = ReturnType<Engine['exportBounds']>;

function importEngine() {
  return import('./open-pencil-engine.ts');
}

/**
 * The largest overflow past any edge of the frame, as a fraction of the frame's size on that axis,
 * rounded up. Zero when everything drawn stays inside the frame.
 */
function measurePadding(bounds: Bounds, frame: { x: number; y: number; width: number; height: number }) {
  if (bounds === null) {
    return 0;
  }
  const overflow = Math.max(
    (frame.x - bounds.minX) / frame.width,
    (bounds.maxX - frame.x - frame.width) / frame.width,
    (frame.y - bounds.minY) / frame.height,
    (bounds.maxY - frame.y - frame.height) / frame.height,
  );
  return overflow > OverflowTolerance ? Math.ceil(overflow * PaddingSteps - OverflowTolerance) / PaddingSteps : 0;
}

/**
 * OpenPencil exports a vector's fill rule only from its fill geometry, which its canvas renderer
 * normally computes. Rebuilds that geometry from each even-odd region so the export keeps the rule.
 * Returns false for a vector whose open segments the rebuilt geometry would drop.
 */
function keepFillRules(engine: Engine, graph: SceneGraph) {
  for (const node of graph.getAllNodes()) {
    const network = node.vectorNetwork;
    const isEvenOdd = network?.regions.some((region) => region.windingRule === 'EVENODD') ?? false;
    if (!network || !isEvenOdd || node.fillGeometry.length > 0) {
      continue;
    }
    if (engine.looseSegments(network).length > 0) {
      return false;
    }
    // Any existing geometry tells OpenPencil to rebuild it; one outline per region replaces it.
    const placeholder = [{ windingRule: 'NONZERO' as const, commandsBlob: new Uint8Array() }];
    graph.updateNode(node.id, { fillGeometry: engine.regenerateFillGeometry(network, placeholder) });
  }
  return true;
}

// ── Supported SVG features ──

/** Elements OpenPencil imports and exports without changing how they draw. */
const ExportableElements = new Set([
  'svg',
  'g',
  'defs',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'use',
]);

/**
 * Properties OpenPencil drops or approximates, with the value that is safe to ignore. `undefined`
 * means any use is unsupported.
 */
const UnsupportedProperties = new Map<string, string | undefined>([
  ['mask', 'none'],
  ['filter', 'none'],
  ['marker', 'none'],
  ['marker-start', 'none'],
  ['marker-mid', 'none'],
  ['marker-end', 'none'],
  ['stroke-dasharray', 'none'],
  ['stroke-miterlimit', '4'],
  ['clip-rule', 'nonzero'],
  ['paint-order', 'normal'],
  ['vector-effect', 'none'],
  ['mix-blend-mode', 'normal'],
  ['isolation', 'auto'],
  ['spreadMethod', 'pad'],
  ['fx', undefined],
  ['fy', undefined],
  ['fr', undefined],
  ['transform-origin', undefined],
  ['transform-box', undefined],
]);

/** Root `overflow` values that ask for the viewport clip on purpose. */
const ClippingOverflow = new Set(['hidden', 'clip', 'scroll', 'auto']);

/**
 * Whether OpenPencil can export this SVG as it draws. Unknown elements, stylesheets, masks, filters,
 * dashes, custom miter limits, and an intentional root clip all keep the original.
 */
export function canImportVector(svg: string) {
  const elements = readDrawingElements(svg);
  return typeof elements !== 'string' && canImportElements(elements);
}

function canImportElements(elements: ReadonlyArray<XmlElement>) {
  return elements.every((element) => {
    const isRoot = element.parent === undefined;
    if (element.attributes.some(([name, value]) => name === 'style' && /!\s*important\b/i.test(value))) {
      return false;
    }
    if (!ExportableElements.has(element.name) || (element.name === 'svg' && !isRoot)) {
      return false;
    }
    const properties = readProperties(element);
    if (isRoot && !isExportableRoot(properties)) {
      return false;
    }
    // OpenPencil treats percentage geometry and physical lengths as bare user units.
    return properties.every(([name, value]) => {
      if (name === 'stop-color' && normalize(value) === 'currentcolor') {
        return false;
      }
      if (
        /^(?:x|y|width|height|cx|cy|r|rx|ry|fx|fy|fr|[xy][12]|stroke-width)$/.test(name) &&
        /(?:in|pt|pc|cm|mm|q)\s*$/i.test(value)
      ) {
        return false;
      }
      if (
        value.includes('%') &&
        (/^(?:x|y|width|height|cx|cy|r|rx|ry|stroke-width)$/.test(name) ||
          (element.name === 'line' && /^[xy][12]$/.test(name)))
      ) {
        return false;
      }
      return !value.includes('var(') && isSupportedProperty(name, value);
    });
  });
}

function isSupportedProperty(name: string, value: string) {
  if (!UnsupportedProperties.has(name)) {
    return true;
  }
  const ignorable = UnsupportedProperties.get(name);
  return ignorable !== undefined && normalize(value) === ignorable;
}

/** OpenPencil keeps the root's default `xMidYMid meet` fit, and an intentional clip keeps the original. */
function isExportableRoot(properties: ReadonlyArray<readonly [string, string]>) {
  return properties.every(([name, value]) => {
    switch (name) {
      case 'overflow':
        return !ClippingOverflow.has(normalize(value));
      case 'preserveAspectRatio':
        return ['xmidymid', 'xmidymid meet'].includes(normalize(value));
      default:
        return true;
    }
  });
}

/** An element's attributes followed by its inline style declarations, which override them. */
function readProperties(element: XmlElement): ReadonlyArray<readonly [string, string]> {
  return element.attributes.flatMap(([name, value]) =>
    name === 'style'
      ? value.split(';').flatMap((declaration) => {
          const colon = declaration.indexOf(':');
          return colon === -1 ? [] : [[declaration.slice(0, colon).trim(), declaration.slice(colon + 1)] as const];
        })
      : [[name, value] as const],
  );
}

function normalize(value: string) {
  return value.trim().replaceAll(/\s+/g, ' ').toLowerCase();
}

function isClose(a: number, b: number) {
  return Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b));
}

function format(value: number) {
  return String(Number(value.toFixed(6)));
}
