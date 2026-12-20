// Point editing for native path layers. The editable model is OpenPencil's vector network of the recipe's own
// path data, in the path's coordinates. `placement` maps those coordinates onto the 1024-point artboard with the
// core renderer's math, so the canvas can show and drag points where the scene draws them.

import type { ImageLayerSpec, LayerSpec, Shape } from '@icon-studio/core/browser';
import { decodeDataUrl, listSvgStyles, shapeSvg } from '@icon-studio/core/browser';
import { regenerateFillGeometry } from '@open-pencil/core/vector';
import type { SceneNode, VectorNetwork, WindingRule } from '@open-pencil/scene-graph';
import { getWorldMatrix } from '@open-pencil/scene-graph/coordinate';
import { computeAccurateBounds } from '@open-pencil/scene-graph/geometry';
import Matrix from '@open-pencil/scene-graph/matrix';
import type { Mat3 } from '@open-pencil/scene-graph/matrix';
import { parseSVGPathData } from '@open-pencil/scene-graph/parse-path';
import type { Vector } from '@open-pencil/scene-graph/primitives';
import { transformVectorNetwork, vectorNetworkToSVGPaths } from '@open-pencil/scene-graph/vector-network';
import { CanvasPoints, getNaturalScale } from '#studio/canvas-geometry';
import type { PencilScene } from '#studio/pencil-scene';
import type { FileContent, StudioState } from '#studio/state';

/** Replace a native path layer's geometry. Name, layout, paint and style edits stay as they are. */
export interface EditPathAction {
  readonly type: 'edit-path';
  readonly index: number;
  readonly d: string;
}

export type PathShape = Extract<Shape, { type: 'path' }>;

/** A path layer that point editing can change without losing anything on save. */
export interface PathModel {
  readonly shape: PathShape;
  /** OpenPencil's network of `shape.d`, in the path's own coordinates. */
  readonly network: VectorNetwork;
  /** From the path's coordinates to the artboard's 1024 points. */
  readonly placement: Mat3;
  /** Decimal places that keep every point within a hundredth of an artboard point. */
  readonly decimals: number;
}

/** A point of the network that a handle can drag. */
export type PathHandle =
  | { readonly kind: 'vertex'; readonly vertex: number }
  | { readonly kind: 'tangent'; readonly segment: number; readonly end: 'start' | 'end' };

// Matches the recipe schema, so an edited path always loads again.
const PathData = /^\s*[Mm][\dMmLlHhVvCcSsQqTtAaZzEe.,+\s-]+$/u;
const DefaultViewBox = [0, 0, CanvasPoints, CanvasPoints] as const;
const UnknownSvgScale = 80;
const Percent = 100;
const ArtboardCenter = CanvasPoints / 2;
// The largest rounding error, in artboard points, that a saved point may have.
const ArtboardPrecision = 0.01;
const MinDecimals = 2;
const MaxDecimals = 6;
// Points that drift further than this from the scene's are not the geometry the canvas draws.
const SceneTolerance = 0.5;

/** Whether double-clicking layer `index` may enter point editing. */
export function canEditPoints(state: StudioState, index: number): boolean {
  if (state.design !== 'default' || isLockedLayer(state, index)) {
    return false;
  }
  const layer = state.config.recipe.layers?.[index];
  return !!layer && layer.type !== 'group' && layer.visible !== false && !!readPathModel(layer, state.files);
}

/**
 * The editable model of a layer, or `undefined` when editing points could change or lose any of it. `files` holds
 * the project's files, which a layer's `src` can name.
 */
export function readPathModel(
  layer: LayerSpec | undefined,
  files: ReadonlyMap<string, FileContent>,
): PathModel | undefined {
  if (!layer || layer.type === 'group') {
    return undefined;
  }
  const shape = readPathShape(layer);
  const markup = readMarkup(layer.src, files);
  if (!shape || markup === undefined || restyle(shapeSvg(shape), markup) !== markup) {
    return undefined;
  }
  const placement = getPlacement(layer, shape);
  const parsed = parseSVGPathData(shape.d, getWindingRule(shape), { includeOpenRegions: false });
  if (!placement || !parsed.ok || parsed.network.vertices.length === 0) {
    return undefined;
  }
  const decimals = getDecimals(placement);
  const model = { shape, network: parsed.network, placement, decimals };
  // Writing the path and reading it back must give the same points in the same order, and the same subpaths
  // closed. Otherwise the first edit would reorder subpaths, or close an open one that ends where it starts.
  const d = writePathData(model, model.network);
  return d !== undefined && listClosures(d) === listClosures(shape.d) ? model : undefined;
}

/** Path data for `network`, or `undefined` if it would not read back as the same points and segments. */
export function writePathData(model: PathModel, network: VectorNetwork): string | undefined {
  const d = vectorNetworkToSVGPaths(network, model.decimals).join('');
  if (!PathData.test(d)) {
    return undefined;
  }
  const parsed = parseSVGPathData(d, getWindingRule(model.shape), { includeOpenRegions: false });
  // A control point and its vertex each round by half a unit in the last place.
  const tolerance = 1.5 * 10 ** -model.decimals;
  return parsed.ok && sameNetwork(parsed.network, network, tolerance) ? d : undefined;
}

/** Each subpath of `d` in order: `Z` when it is closed, else `O`. */
export function listClosures(d: string) {
  let closures = '';
  let open = false;
  for (const [command] of d.matchAll(/[MmZzLlHhVvCcSsQqTtAa]/gu)) {
    if (command === 'M' || command === 'm') {
      closures += open ? 'O' : '';
      open = true;
    } else if (command === 'Z' || command === 'z') {
      closures += open ? 'Z' : '';
      open = false;
    } else {
      // Drawing after a close starts a new subpath at the closed one's start.
      open = true;
    }
  }
  return closures + (open ? 'O' : '');
}

/**
 * The layer with new path data, its `src` written out as markup. Paint and the inspector's style edits stay on the
 * new geometry. `files` holds the project's files, which a layer's `src` can name.
 */
export function editPathLayer(
  layer: ImageLayerSpec,
  d: string,
  files: ReadonlyMap<string, FileContent>,
): ImageLayerSpec | undefined {
  const shape = readPathShape(layer);
  const markup = readMarkup(layer.src, files);
  if (!shape || markup === undefined || !PathData.test(d) || restyle(shapeSvg(shape), markup) !== markup) {
    return undefined;
  }
  const next = { ...shape, d };
  const src = restyle(shapeSvg(next), markup);
  return src === undefined ? undefined : { ...layer, artwork: { ...layer.artwork, shape: next }, src };
}

/** The network with one handle moved by `delta`, given in the path's coordinates. */
export function moveHandle(network: VectorNetwork, handle: PathHandle, delta: Vector): VectorNetwork {
  if (handle.kind === 'vertex') {
    // Tangents are relative to their vertex, so the curves on either side follow it.
    return {
      ...network,
      vertices: network.vertices.map((vertex, i) =>
        i === handle.vertex ? { ...vertex, x: vertex.x + delta.x, y: vertex.y + delta.y } : vertex,
      ),
    };
  }
  const key = handle.end === 'start' ? 'tangentStart' : 'tangentEnd';
  return {
    ...network,
    segments: network.segments.map((segment, i) =>
      i === handle.segment
        ? { ...segment, [key]: { x: segment[key].x + delta.x, y: segment[key].y + delta.y } }
        : segment,
    ),
  };
}

/** An artboard distance in the path's coordinates. */
export function toPathDelta(placement: Mat3, delta: Vector): Vector | undefined {
  const inverse = Matrix.invert(placement);
  return inverse ? mapVector(inverse, delta) : undefined;
}

/** OpenPencil's network for the layer, in artboard points, when the layer draws exactly one vector. */
export function readSceneNetwork(
  scene: Pick<PencilScene, 'graph' | 'layerIds'>,
  index: number,
): VectorNetwork | undefined {
  const vector = findVector(scene, index);
  return vector?.vectorNetwork
    ? transformVectorNetwork(getWorldMatrix(vector, scene.graph), vector.vectorNetwork)
    : undefined;
}

function findVector(scene: Pick<PencilScene, 'graph' | 'layerIds'>, index: number) {
  const id = scene.layerIds.get(index);
  const root = id === undefined ? undefined : scene.graph.getNode(id);
  if (!root) {
    return undefined;
  }
  const vectors: Array<SceneNode> = [];
  const pending = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === 'VECTOR') {
      vectors.push(node);
    } else {
      pending.push(...scene.graph.getChildren(node.id));
    }
  }
  const [vector] = vectors;
  return vectors.length === 1 ? vector : undefined;
}

/** Capture the original node once. Every move is absolute, so rounding never accumulates. */
export function beginPointEdit(scene: PencilScene, index: number, model: PathModel, files: StudioState['files']) {
  const id = scene.layerIds.get(index);
  const vector = findVector(scene, index);
  const local = vector && Matrix.invert(getWorldMatrix(vector, scene.graph));
  const path = Matrix.invert(model.placement);
  if (!id || !vector?.vectorNetwork || !local || !path) {
    return;
  }
  const original = { vectorNetwork: vector.vectorNetwork, fillGeometry: vector.fillGeometry };
  let active = true;
  let data: string | undefined;
  const cancel = scene.beginPoints({
    id,
    project: (layer) => (data === undefined ? layer : (editPathLayer(layer, data, files) ?? layer)),
    cancel() {
      active = false;
      if (scene.graph.getNode(vector.id) === vector) {
        scene.graph.updateNode(vector.id, original);
      }
    },
  });
  return {
    cancel,
    update(network: VectorNetwork) {
      if (!active || scene.graph.getNode(vector.id) !== vector) {
        return;
      }
      const vectorNetwork = placeNetwork(local, placeNetwork(model.placement, network));
      scene.graph.updateNode(vector.id, {
        vectorNetwork,
        fillGeometry: regenerateFillGeometry(vectorNetwork, original.fillGeometry),
      });
      const world = readSceneNetwork(scene, index);
      if (!world) {
        return;
      }
      const projected = placeNetwork(path, world);
      data = writePathData(model, projected);
      return data === undefined ? undefined : { world, d: data };
    },
  };
}

/** Whether OpenPencil's world-space network draws the same geometry as `model`, as far as the eye can tell. */
export function matchesScene(model: PathModel, world: VectorNetwork): boolean {
  if (world.vertices.length === 0) {
    return false;
  }
  const expected = computeAccurateBounds(placeNetwork(model.placement, model.network));
  const actual = computeAccurateBounds(world);
  return (
    Math.abs(expected.x - actual.x) <= SceneTolerance &&
    Math.abs(expected.y - actual.y) <= SceneTolerance &&
    Math.abs(expected.width - actual.width) <= SceneTolerance &&
    Math.abs(expected.height - actual.height) <= SceneTolerance
  );
}

/** The network in artboard points. */
export function placeNetwork(placement: Mat3, network: VectorNetwork): VectorNetwork {
  return {
    vertices: network.vertices.map((vertex) => ({ ...vertex, ...Matrix.mapPoint(placement, vertex) })),
    segments: network.segments.map((segment) => ({
      ...segment,
      tangentStart: mapVector(placement, segment.tangentStart),
      tangentEnd: mapVector(placement, segment.tangentEnd),
    })),
    regions: network.regions,
  };
}

/**
 * The core renderer's placement of a native shape: the shape's `transform`, the `viewBox` fitted into the art's
 * size with `xMidYMid meet`, the art contain-fitted into the artboard, then the layer's layout about its center.
 */
export function getPlacement(layer: ImageLayerSpec, shape: Shape): Mat3 | undefined {
  const own = parseTransform(shape.transform);
  if (!own) {
    return undefined;
  }
  const [minX, minY, boxWidth, boxHeight] = shape.viewBox ?? DefaultViewBox;
  const [width, height] = shape.viewport ?? [boxWidth, boxHeight];
  const fit = Math.min(CanvasPoints / width, CanvasPoints / height);
  const fittedWidth = width * fit;
  const fittedHeight = height * fit;
  const meet = Math.min(fittedWidth / boxWidth, fittedHeight / boxHeight);
  const left = (CanvasPoints - fittedWidth) / 2 + (fittedWidth - boxWidth * meet) / 2 - minX * meet;
  const top = (CanvasPoints - fittedHeight) / 2 + (fittedHeight - boxHeight * meet) / 2 - minY * meet;
  const frame = Matrix.multiply(Matrix.translated(left, top), Matrix.scaled(meet, meet));

  const layout = layer.layout;
  const factor = (layout?.scale ?? getNaturalScale({ width, height }, UnknownSvgScale)) / Percent;
  const centerX = ArtboardCenter + ((layout?.x ?? 0) / Percent) * CanvasPoints;
  const centerY = ArtboardCenter + ((layout?.y ?? 0) / Percent) * CanvasPoints;
  const placed = Matrix.multiply(
    Matrix.translated(centerX, centerY),
    Matrix.rotated(toRadians(layout?.rotation ?? 0)),
    Matrix.scaled(factor, factor),
    Matrix.translated(-ArtboardCenter, -ArtboardCenter),
  );
  const result = Matrix.multiply(placed, frame, own);
  return Matrix.invert(result) ? result : undefined;
}

/** An SVG `transform` list as a matrix, or `undefined` if any function has the wrong number of values. */
export function parseTransform(text: string | undefined): Mat3 | undefined {
  let matrix = Matrix.identity();
  if (!text) {
    return matrix;
  }
  for (const [, name, args] of text.matchAll(/(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/gu)) {
    const values = (args ?? '')
      .trim()
      .split(/[\s,]+/u)
      .filter(Boolean)
      .map(Number);
    if (values.some((value) => !Number.isFinite(value))) {
      return undefined;
    }
    const step = transformStep(name ?? '', values);
    if (!step) {
      return undefined;
    }
    matrix = Matrix.multiply(matrix, step);
  }
  return matrix;
}

function transformStep(name: string, values: ReadonlyArray<number>): Mat3 | undefined {
  const [a = 0, b, c, d, e, f] = values;
  switch (name) {
    case 'matrix':
      return values.length === 6 ? [a, c ?? 0, e ?? 0, b ?? 0, d ?? 0, f ?? 0, 0, 0, 1] : undefined;
    case 'translate':
      return values.length === 1 || values.length === 2 ? Matrix.translated(a, b ?? 0) : undefined;
    case 'scale':
      return values.length === 1 || values.length === 2 ? Matrix.scaled(a, b ?? a) : undefined;
    case 'rotate':
      return values.length === 1 || values.length === 3 ? Matrix.rotated(toRadians(a), b ?? 0, c ?? 0) : undefined;
    case 'skewX':
      return values.length === 1 ? [1, Math.tan(toRadians(a)), 0, 0, 1, 0, 0, 0, 1] : undefined;
    case 'skewY':
      return values.length === 1 ? [1, 0, 0, Math.tan(toRadians(a)), 1, 0, 0, 0, 1] : undefined;
    default:
      return undefined;
  }
}

/**
 * `base` with the indexed style values of `styled`, as the document stores a layer's color and stroke edits.
 * `undefined` when the two do not list the same styles.
 */
export function restyle(base: string, styled: string | undefined): string | undefined {
  if (styled === undefined) {
    return undefined;
  }
  const fields = listSvgStyles(base);
  const values = listSvgStyles(styled);
  if (fields.length !== values.length) {
    return undefined;
  }
  let text = base;
  for (const [i, field] of [...fields.entries()].toReversed()) {
    const value = values[i];
    if (!value || value.property !== field.property) {
      return undefined;
    }
    if (value.value === field.value && !field.implicit) {
      continue;
    }
    const replacement = field.implicit ? ` ${field.property}="${value.value}"` : value.value;
    text =
      text.slice(0, field.start) + replacement + text.slice(field.start + (field.implicit ? 0 : field.value.length));
  }
  return text;
}

/** The SVG markup of a layer's `src`: inline, a data URL or a project file. */
function readMarkup(src: string | undefined, files: ReadonlyMap<string, FileContent>) {
  if (!src) {
    return undefined;
  }
  if (src.startsWith('data:image/svg')) {
    try {
      return new TextDecoder().decode(decodeDataUrl(src));
    } catch {
      return undefined;
    }
  }
  const content = src.trimStart().startsWith('<') ? src : files.get(src);
  return typeof content === 'string' ? content : undefined;
}

function readPathShape(layer: ImageLayerSpec): PathShape | undefined {
  const art = layer.artwork;
  // A source, element or asset key links the layer to artwork it does not own.
  if (!art?.shape || art.source !== undefined || art.element !== undefined || art.key !== undefined) {
    return undefined;
  }
  return art.shape.type === 'path' ? art.shape : undefined;
}

function isLockedLayer(state: StudioState, index: number) {
  const layer = state.initialLayers[index];
  return !!layer && state.locked?.has(layer) === true;
}

function getWindingRule(shape: PathShape): WindingRule {
  return shape.paint?.['fill-rule'] === 'evenodd' ? 'EVENODD' : 'NONZERO';
}

function getDecimals(placement: Mat3) {
  // The largest stretch of a path unit on the artboard bounds how far rounding can move a point.
  const [a = 0, c = 0, , b = 0, d = 0] = placement;
  const stretch = Math.hypot(a, c) + Math.hypot(b, d);
  const decimals = Math.ceil(Math.log10(stretch / ArtboardPrecision));
  return Math.min(MaxDecimals, Math.max(MinDecimals, decimals));
}

function sameNetwork(a: VectorNetwork, b: VectorNetwork, tolerance: number) {
  const near = (p: Vector, q: Vector) => Math.abs(p.x - q.x) <= tolerance && Math.abs(p.y - q.y) <= tolerance;
  return (
    a.vertices.length === b.vertices.length &&
    a.segments.length === b.segments.length &&
    a.regions.length === b.regions.length &&
    a.vertices.every((vertex, i) => near(vertex, b.vertices[i] ?? { x: Number.NaN, y: Number.NaN })) &&
    a.segments.every((segment, i) => {
      const other = b.segments[i];
      return (
        !!other &&
        segment.start === other.start &&
        segment.end === other.end &&
        near(segment.tangentStart, other.tangentStart) &&
        near(segment.tangentEnd, other.tangentEnd)
      );
    }) &&
    a.regions.every((region, i) => JSON.stringify(region.loops) === JSON.stringify(b.regions[i]?.loops))
  );
}

/** A direction or distance through the matrix, without its translation. */
function mapVector(matrix: Mat3, vector: Vector): Vector {
  const [a = 0, c = 0, , b = 0, d = 0] = matrix;
  return { x: a * vector.x + c * vector.y, y: b * vector.x + d * vector.y };
}

function toRadians(degrees: number) {
  return (degrees * Math.PI) / 180;
}
