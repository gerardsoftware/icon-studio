import { shapeSvg } from '@icon-studio/core/browser';
import type { ImageLayerSpec } from '@icon-studio/core/browser';
import { createSVGNodesFromImport, prepareSVGImport } from '@open-pencil/core/io/formats/svg';
import { SceneGraph } from '@open-pencil/scene-graph';
import type { VectorNetwork } from '@open-pencil/scene-graph';
import { getWorldMatrix } from '@open-pencil/scene-graph/coordinate';
import Matrix from '@open-pencil/scene-graph/matrix';
import { transformVectorNetwork } from '@open-pencil/scene-graph/vector-network';
import { describe, expect, it } from 'vite-plus/test';
import { DefaultPreset, Shapes } from '#presets/presets';
import { buildImportAction } from '#studio/import';
import { ImageCache } from '#studio/layer-art';
import {
  canEditPoints,
  editPathLayer,
  listClosures,
  matchesScene,
  moveHandle,
  parseTransform,
  placeNetwork,
  readPathModel,
  readSceneNetwork,
  toPathDelta,
  writePathData,
} from '#studio/pencil-points';
import type { PathModel, PathShape } from '#studio/pencil-points';
import { PencilScene } from '#studio/pencil-scene';
import { createStudioState, getLayers, serializeRecipe, studioReducer } from '#studio/state';
import type { FileContent, StudioAction, StudioState } from '#studio/state';

const empty = createStudioState(DefaultPreset);
const NoFiles = new Map<string, string>();
const spark = {
  type: 'add-layer',
  name: 'Spark',
  shape: Shapes.spark,
  file: { path: 'spark.svg', content: shapeSvg(Shapes.spark) },
} as const;

function edit(state: StudioState, ...actions: Array<StudioAction>) {
  return actions.reduce(studioReducer, state);
}

function withSpark(...actions: Array<StudioAction>) {
  const state = edit(empty, spark, ...actions);
  const index = getLayers(state).findIndex((layer) => layer.name === 'Spark');
  return { state, index };
}

function imageLayer(state: StudioState, index: number): ImageLayerSpec {
  const layer = getLayers(state)[index];
  if (!layer || layer.type === 'group') {
    throw new Error('Expected an image layer');
  }
  return layer;
}

function pathLayer(shape: Omit<PathShape, 'type'>) {
  const art: PathShape = { type: 'path', ...shape };
  return { name: 'Path', artwork: { shape: art }, src: shapeSvg(art) } satisfies ImageLayerSpec;
}

/** A path drawn with its own transform, in a view box letterboxed in its viewport, then moved off center. */
const Wave = {
  d: 'M10 10C60 -20 140 -20 190 10L190 90Q100 60 10 90Z',
  viewBox: [0, 0, 200, 50],
  viewport: [400, 200],
  transform: 'translate(10 5) scale(0.5)',
} as const;

function waveLayer(): ImageLayerSpec {
  return { ...pathLayer(Wave), name: 'Wave', layout: { x: 8.59375, y: -6.0546875, scale: 60, rotation: 30 } };
}

function model(layer: ImageLayerSpec, files: ReadonlyMap<string, FileContent> = NoFiles): PathModel {
  const result = readPathModel(layer, files);
  if (!result) {
    throw new Error('Expected an editable path');
  }
  return result;
}

/** Drag the first point by an artboard distance and return the path data the canvas commits. */
function dragFirstPoint(path: PathModel, delta: { x: number; y: number }) {
  const local = toPathDelta(path.placement, delta);
  const d = local && writePathData(path, moveHandle(path.network, { kind: 'vertex', vertex: 0 }, local));
  if (!d) {
    throw new Error('Expected path data');
  }
  return d;
}

describe('Point editing entry', () => {
  it('allows only unlocked, visible native paths in the default design', () => {
    const { state, index } = withSpark();
    expect(canEditPoints(state, index)).toBe(true);

    const locked = edit(state, { type: 'toggle-lock', index });
    expect(canEditPoints(locked, index)).toBe(false);
    const hidden = edit(state, { type: 'toggle-layer-visibility', index });
    expect(canEditPoints(hidden, index)).toBe(false);
    const dark = edit(state, { type: 'add-variant', preset: 'dark' });
    expect(dark.design).not.toBe('default');
    expect(canEditPoints(dark, index)).toBe(false);

    const circle = edit(empty, {
      type: 'add-layer',
      name: 'Circle',
      shape: Shapes.circle,
      file: { path: 'circle.svg', content: shapeSvg(Shapes.circle) },
    });
    const circleIndex = getLayers(circle).findIndex((layer) => layer.name === 'Circle');
    expect(canEditPoints(circle, circleIndex)).toBe(false);
  });

  it('refuses paths it cannot write back as they were', () => {
    expect(readPathModel(pathLayer({ d: 'M0 0L10 10M20 20L30 30' }), NoFiles)).toBeDefined();
    expect(readPathModel(pathLayer({ d: 'M0 0A10 10 0 0 1 20 0Z' }), NoFiles)).toBeDefined();
    // An open path that ends at its start would be written closed.
    expect(readPathModel(pathLayer({ d: 'M0 0L100 0L100 100L0 0' }), NoFiles)).toBeUndefined();
    // A filled region is written before an open path, which would reorder the points.
    expect(readPathModel(pathLayer({ d: 'M0 0L10 10M20 20L30 20L30 30Z' }), NoFiles)).toBeUndefined();
    // Linked artwork belongs to its source, and other markup is not the shape's.
    const layer = pathLayer({ d: 'M0 0L10 0L10 10Z' });
    expect(readPathModel({ ...layer, artwork: { ...layer.artwork, source: 'mark.svg' } }, NoFiles)).toBeUndefined();
    expect(readPathModel({ ...layer, src: layer.src.replace('d="', 'data-x="1" d="') }, NoFiles)).toBeUndefined();
    expect(readPathModel({ ...layer, src: 'mark.svg' }, NoFiles)).toBeUndefined();
    expect(readPathModel({ ...layer, src: 'mark.svg' }, new Map([['mark.svg', layer.src]]))).toBeDefined();
    expect(listClosures('M1 1L5 5ZL9 1Z')).toBe('ZZ');
  });
});

describe('Point editing placement', () => {
  it('reads SVG transform lists like the renderer', () => {
    const matrix = parseTransform('translate(10 5) rotate(90 1 1) scale(2,3) skewX(0)');
    expect(matrix && Matrix.mapPoint(matrix, { x: 1, y: 1 })).toMatchObject({
      x: expect.closeTo(9, 9),
      y: expect.closeTo(7, 9),
    });
    expect(parseTransform('rotate(1 2)')).toBeUndefined();
  });

  it('puts every point where OpenPencil imports the placed layer', () => {
    const layer = waveLayer();
    // The layout about the center, then the 400×200 viewport contain-fitted to 1024×512 and the 200×50 view box
    // fitted inside it. OpenPencil ignores a nested <svg> element's view box, so the fit is a group transform.
    const placed = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
      <g transform="translate(600 450) rotate(30) scale(0.6) translate(-512 -512)">
        <g transform="translate(0 384) scale(5.12)">
          <path transform="translate(10 5) scale(0.5)" fill="#FFFFFF" d="${Wave.d}"/>
        </g>
      </g>
    </svg>`;
    const graph = new SceneGraph();
    const pageId = graph.getPages()[0]?.id;
    const data = prepareSVGImport(placed);
    expect(pageId && data && createSVGNodesFromImport(graph, pageId, data, {})).toBeTruthy();
    const vector = [...graph.getAllNodes()].find((node) => node.type === 'VECTOR');
    if (!vector?.vectorNetwork) {
      throw new Error('Expected a vector');
    }
    const world: VectorNetwork = transformVectorNetwork(getWorldMatrix(vector, graph), vector.vectorNetwork);

    const path = model(layer);
    expect(matchesScene(path, world)).toBe(true);
    const ours = placeNetwork(path.placement, path.network);
    // OpenPencil rounds imported points to hundredths in the art's own units.
    for (const [i, point] of world.vertices.entries()) {
      expect(ours.vertices[i]?.x).toBeCloseTo(point.x, 0);
      expect(ours.vertices[i]?.y).toBeCloseTo(point.y, 0);
    }
    const moved = { ...world, vertices: world.vertices.map((point) => ({ ...point, x: point.x + 2 })) };
    expect(matchesScene(path, moved)).toBe(false);
  });
});

describe('Point editing in the canvas scene', () => {
  it('keeps a single editable network when a path has an outside stroke', () => {
    const { state, index } = withSpark(
      { type: 'set-stroke-width', layer: 0, index: 2, width: 24, svg: shapeSvg(Shapes.spark) },
      { type: 'edit-shape', index: 0, change: { property: 'strokePosition', value: 'outside' } },
    );
    const scene = new PencilScene();
    const images = new ImageCache(() => {});
    try {
      scene.sync(state, images, false);
      const world = readSceneNetwork(scene, index);
      const path = model(imageLayer(state, index));
      expect(path.shape.strokePosition).toBe('outside');
      expect(world && matchesScene(path, world)).toBe(true);
      const d = dragFirstPoint(path, { x: 20, y: 0 });
      const edited = edit(state, { type: 'edit-path', index, d });
      expect(imageLayer(edited, index).artwork?.shape).toMatchObject({ d, strokePosition: 'outside' });
      expect(imageLayer(edited, index).src).toContain('stroke-width="48"');
    } finally {
      scene.dispose();
      images.dispose();
    }
  });

  it('finds the points where the canvas scene draws a moved, letterboxed and transformed path', () => {
    const wave = waveLayer();
    const state = { ...empty, config: { ...empty.config, recipe: { ...empty.config.recipe, layers: [wave] } } };
    const scene = new PencilScene();
    const images = new ImageCache(() => {});
    try {
      scene.sync(state, images, false);
      const world = readSceneNetwork(scene, 0);
      expect(world && matchesScene(model(wave), world)).toBe(true);
      expect(world && matchesScene(model({ ...wave, layout: { ...wave.layout, x: 9 } }), world)).toBe(false);
    } finally {
      scene.dispose();
      images.dispose();
    }
  });
});

describe('Point edits', () => {
  it('moves a point by an artboard distance and keeps the curves attached', () => {
    const path = model(pathLayer({ d: 'M0 0C10 0 20 10 20 20L0 20Z', transform: 'scale(2)' }));
    const d = dragFirstPoint(path, { x: 10, y: 4 });
    // The 1024-unit frame fills the artboard at its natural 100% scale, and the transform doubles each unit.
    const unit = 2;
    expect(
      d.startsWith(`M${round(10 / unit)} ${round(4 / unit)}C${round(10 + 10 / unit)} ${round(4 / unit)} 20 10`),
    ).toBe(true);
  });

  it('commits one undoable edit that keeps name, layout, paint and style edits through save and reload', async () => {
    const { state: added, index } = withSpark(
      { type: 'update-layout', index: 0, layout: { x: 12, scale: 70, rotation: 15 } },
      {
        type: 'set-color',
        target: { design: 'default', layer: 0, slot: 'svg', index: 0 },
        color: '#00CCAA',
        svg: shapeSvg(Shapes.spark),
      },
    );
    expect(index).toBe(0);
    const before = imageLayer(added, index);
    const d = dragFirstPoint(model(before), { x: 30, y: -12 });
    const edited = edit(added, { type: 'edit-path', index, d });
    const after = imageLayer(edited, index);

    expect(after).toEqual({
      ...before,
      artwork: { ...before.artwork, shape: { ...Shapes.spark, d } },
      src: before.src?.replace(Shapes.spark.d, d),
    });
    expect(after.src).toContain('fill="#00CCAA"');
    expect(canEditPoints(edited, index)).toBe(true);
    expect(edit(edited, { type: 'undo' }).config).toEqual(added.config);

    const content = serializeRecipe(edited, 'wrapper');
    const reopened = edit(empty, await buildImportAction([{ path: 'icon.json', content }]));
    expect(imageLayer(reopened, index)).toMatchObject({
      name: 'Spark',
      layout: before.layout,
      artwork: { shape: { type: 'path', d } },
      src: after.src,
    });
  });

  it('carries new geometry into the Dark variant under its own colors', () => {
    const { state: added, index } = withSpark();
    // A new shape layer names its file until a style edit writes its markup.
    expect(imageLayer(added, index).src).toBe('spark.svg');
    expect(canEditPoints(added, index)).toBe(true);
    const svg = shapeSvg(Shapes.spark);
    const dark = edit(
      added,
      { type: 'add-variant', preset: 'dark' },
      { type: 'set-color', target: { design: 'dark', layer: index, slot: 'svg', index: 0 }, color: '#112233', svg },
      { type: 'select-variant', id: 'default' },
    );
    const d = dragFirstPoint(model(imageLayer(dark, index), dark.files), { x: 20, y: 0 });
    const edited = edit(dark, { type: 'edit-path', index, d });
    const darkLayer = edited.config.variants?.dark?.design?.recipe.layers?.[index];
    expect(darkLayer).toMatchObject({ src: expect.stringContaining(`d="${d}"`) });
    expect(darkLayer).toMatchObject({ src: expect.stringContaining('fill="#112233"') });
  });

  it('leaves the layer alone when the path data cannot be read back', () => {
    const layer = pathLayer({ d: 'M0 0L10 0L10 10Z' });
    expect(editPathLayer(layer, 'L0 0', NoFiles)).toBeUndefined();
    expect(
      editPathLayer({ ...layer, artwork: { ...layer.artwork, key: 'mark' } }, 'M0 0L5 0L5 5Z', NoFiles),
    ).toBeUndefined();
  });
});

function round(value: number) {
  return Number(value.toFixed(3)).toString();
}
