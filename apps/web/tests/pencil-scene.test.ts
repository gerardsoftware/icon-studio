import type { IconConfigV1, LayerSpec } from '@icon-studio/core/browser';
import { createCanvas } from '@napi-rs/canvas';
import type { SceneNode } from '@open-pencil/scene-graph';
import { afterEach, describe, expect, it } from 'vite-plus/test';

import { DefaultPreset } from '#presets/presets';
import { ImageCache, resolveSource } from '#studio/layer-art';
import { PencilScene } from '#studio/pencil-scene';
import { createStudioState } from '#studio/state';
import type { FileContent, StudioState } from '#studio/state';

type Recipe = IconConfigV1['recipe'];

const NoGlass = { enabled: false } as const;
const Clear = { colors: ['#00000000', '#00000000'] } as const;
const Square =
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><path d="M0 0H100V100H0Z" fill="#123456"/></svg>';
// A frame with an even-odd hole through its middle half.
const Donut =
  '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><path fill-rule="evenodd" d="M0 0H100V100H0Z M25 25H75V75H25Z"/></svg>';
const Wide =
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><path d="M0 0H200V100H0Z"/></svg>';

const scenes: Array<PencilScene> = [];
const images = new ImageCache(() => {});

afterEach(() => {
  for (const scene of scenes.splice(0)) {
    scene.dispose();
  }
});

function studio(recipe: Recipe, files: ReadonlyMap<string, FileContent> = new Map(), locked: Array<number> = []) {
  const base = createStudioState(DefaultPreset);
  const layers = recipe.layers ?? [];
  return {
    ...base,
    config: { ...base.config, recipe },
    files,
    initialLayers: layers,
    locked: new Set(locked.flatMap((index) => layers.slice(index, index + 1))),
  } satisfies StudioState;
}

function open(state: StudioState, ignoreOpacity = false) {
  const scene = new PencilScene();
  scenes.push(scene);
  scene.sync(state, images, ignoreOpacity);
  return scene;
}

function node(scene: PencilScene, id: string | undefined): SceneNode {
  const found = id === undefined ? undefined : scene.graph.getNode(id);
  if (!found) {
    throw new Error(`Expected node ${id}`);
  }
  return found;
}

function subtree(scene: PencilScene, id: string): Array<SceneNode> {
  const root = node(scene, id);
  return [root, ...root.childIds.flatMap((child) => subtree(scene, child))];
}

function wrapper(scene: PencilScene, index: number) {
  return node(scene, scene.layerIds.get(index));
}

function pngBytes(width: number, height: number) {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, width, height);
  return new Uint8Array(canvas.toBuffer('image/png'));
}

describe('PencilScene', () => {
  it('imports vector art as unclipped vectors placed like the core renderer', () => {
    const scene = open(
      studio({
        background: Clear,
        layers: [{ src: Square, layout: { scale: 50, x: 10, y: -20 }, liquidGlass: NoGlass }],
      }),
    );

    const frame = wrapper(scene, 0);
    expect(frame).toMatchObject({ type: 'FRAME', clipsContent: false, fills: [], width: 512 });
    expect([frame.x, frame.y]).toEqual([expect.closeTo(358.4), expect.closeTo(51.2)]);
    const nodes = subtree(scene, frame.id);
    expect(nodes.some((item) => item.type === 'VECTOR')).toBe(true);
    expect(nodes.filter((item) => item.type === 'FRAME').every((item) => !item.clipsContent)).toBe(true);
    expect(scene.transforms.get('layers.0')).toEqual({ x: 10, y: -20, scale: 50 });
    const box = scene.items[0]?.box;
    expect([box?.left, box?.top, box?.width, box?.height]).toEqual([
      expect.closeTo(0.35),
      expect.closeTo(0.05),
      expect.closeTo(0.5),
      expect.closeTo(0.5),
    ]);
  });

  it('fits off-square art by its longer side and defaults to its natural scale', () => {
    const scene = open(studio({ layers: [{ src: Wide }] }));

    const transform = scene.transforms.get('layers.0');
    expect(transform?.scale).toBeCloseTo(19.53, 2);
    const frame = wrapper(scene, 0);
    expect(frame.width / frame.height).toBeCloseTo(2);
  });

  it('keeps node IDs when a layout changes and reads back the layout the graph holds', () => {
    const layers = [{ id: 'mark', src: Square, layout: { scale: 50 } }] satisfies Array<LayerSpec>;
    const scene = open(studio({ layers }));
    const ids = subtree(scene, wrapper(scene, 0).id).map((item) => item.id);
    const vector = subtree(scene, wrapper(scene, 0).id).find((item) => item.type === 'VECTOR');
    const width = vector?.width ?? 0;

    scene.sync(studio({ layers: [{ id: 'mark', src: Square, layout: { scale: 100, x: 5 } }] }), images, false);
    expect(subtree(scene, wrapper(scene, 0).id).map((item) => item.id)).toEqual(ids);
    expect(node(scene, vector?.id).width).toBeCloseTo(width * 2);

    const layout = { x: 12.5, y: -7.25, scale: 150, rotation: 30 };
    scene.applyLayouts(new Map([[0, layout]]));
    expect(scene.readLayout(0)).toEqual(layout);
    expect(scene.transforms.get('layers.0')).toEqual(layout);
    expect(subtree(scene, wrapper(scene, 0).id).map((item) => item.id)).toEqual(ids);

    scene.applyLayouts(new Map([[0, { x: 900, y: 0, scale: 1000 }]]));
    expect(scene.readLayout(0)).toEqual({ x: 512, y: 0, scale: 400 });
  });

  it('selects both halves of a centered stroke outside and inside the original frame', async () => {
    const src =
      '<svg viewBox="0 0 24 24"><path d="M8 0H24V24H0V8H8V16H16V8H8Z" fill="none" stroke="#000" stroke-width="1"/></svg>';
    const scene = open(studio({ layers: [{ src, layout: { scale: 60 } }] }));
    const ready = Promise.withResolvers<void>();
    const cache = new ImageCache(ready.resolve);
    const source = resolveSource(new Map(), src);
    if (!source) {
      throw new Error('Expected inline SVG');
    }
    try {
      cache.get(source);
      await ready.promise;
      scene.measure(cache);
      expect(scene.pick({ x: 0.194, y: 0.5 })).toBe(0);
      expect(scene.pick({ x: 0.206, y: 0.5 })).toBe(0);
      expect(scene.pick({ x: 0.806, y: 0.5 })).toBe(0);
      expect(scene.pick({ x: 0.5, y: 0.5 })).toBeUndefined();
      expect(scene.pick({ x: 0.28, y: 0.5 })).toBeUndefined();
    } finally {
      cache.dispose();
    }
  });

  it('hits vector geometry, through holes to the layer below', () => {
    const scene = open(
      studio({
        layers: [
          { name: 'Donut', src: Donut, layout: { scale: 100 } },
          { name: 'Plate', fill: { type: 'solid', color: '#ffffff' }, layout: { scale: 20 } },
        ],
      }),
    );

    expect(scene.pick({ x: 0.1, y: 0.1 })).toBe(0);
    // The hole shows the squircle beneath.
    expect(scene.pick({ x: 0.5, y: 0.5 })).toBe(1);
    // Inside the hole but beside the small squircle, nothing paints.
    expect(scene.pick({ x: 0.3, y: 0.3 })).toBeUndefined();
  });

  it('skips locked and hidden layers when picking', () => {
    const layers = [
      { name: 'Top', src: Square, layout: { scale: 100 } },
      { name: 'Hidden', src: Square, layout: { scale: 100 }, visible: false },
      { name: 'Bottom', src: Square, layout: { scale: 100 } },
    ] satisfies Array<LayerSpec>;
    const scene = open(studio({ layers }, new Map(), [0]));

    expect(wrapper(scene, 0).locked).toBe(true);
    expect(wrapper(scene, 1).visible).toBe(false);
    expect(scene.pick({ x: 0.5, y: 0.5 })).toBe(2);
  });

  it('orders layers bottom first and keeps them through a reorder', () => {
    const a = { id: 'a', src: Square };
    const b = { id: 'b', fill: { type: 'solid', color: '#ff0000' } } satisfies LayerSpec;
    const scene = open(studio({ layers: [a, b] }));
    const [first, second] = [wrapper(scene, 0).id, wrapper(scene, 1).id];
    expect(node(scene, scene.pageId).childIds).toEqual([second, first]);

    scene.sync(studio({ layers: [b, a] }), images, false);
    expect([wrapper(scene, 0).id, wrapper(scene, 1).id]).toEqual([second, first]);
    expect(node(scene, scene.pageId).childIds).toEqual([first, second]);
  });

  it('builds groups as unclipped frames with their presentation', () => {
    const scene = open(
      studio({
        layers: [
          {
            type: 'group',
            name: 'Pair',
            opacity: 50,
            blendMode: 'multiply',
            layers: [
              { name: 'One', src: Square, layout: { scale: 20, x: -30 } },
              { name: 'Two', src: Square, layout: { scale: 20, x: 30 } },
            ],
          },
        ],
      }),
    );

    const group = wrapper(scene, 0);
    expect(group).toMatchObject({
      type: 'FRAME',
      width: 1024,
      clipsContent: false,
      opacity: 0.5,
      blendMode: 'MULTIPLY',
    });
    expect(group.childIds).toHaveLength(2);
    expect(scene.transforms.has('layers.0.layers.1')).toBe(true);
    expect(scene.readLayout(0)).toBeUndefined();
    expect(scene.pick({ x: 0.2, y: 0.5 })).toBe(0);
    expect(scene.pick({ x: 0.5, y: 0.5 })).toBeUndefined();
  });

  it('draws raster art as an image fill and drops image data with its layer', () => {
    const files = new Map([['photo.png', pngBytes(40, 20)]]);
    const scene = open(studio({ layers: [{ src: 'photo.png', layout: { scale: 100 } }] }, files));

    const [image] = subtree(scene, wrapper(scene, 0).id).filter((item) => item.type === 'RECTANGLE');
    const paint = image?.fills[0];
    expect(paint?.type).toBe('IMAGE');
    expect(scene.graph.images.has(paint?.imageHash ?? '')).toBe(true);
    expect(scene.transforms.get('layers.0')?.scale).toBe(100);
    expect(image?.width).toBeCloseTo(1024);
    expect(image?.height).toBeCloseTo(512);

    scene.sync(studio({ layers: [] }, files), images, false);
    expect(scene.graph.images.size).toBe(0);
    expect(node(scene, scene.pageId).childIds).toEqual([]);
  });

  it('recolors vectors with a solid fill and puts its alpha on the layer', () => {
    const scene = open(
      studio({
        layers: [{ src: Square, opacity: 50, fill: { type: 'solid', color: '#ff000080' }, liquidGlass: NoGlass }],
      }),
    );

    const vector = subtree(scene, wrapper(scene, 0).id).find((item) => item.type === 'VECTOR');
    expect(vector?.fills[0]?.color).toMatchObject({ r: 1, g: 0, b: 0 });
    expect(wrapper(scene, 0).opacity).toBeCloseTo(0.5 * (128 / 255));
  });

  it('draws a fill-only layer as the squircle and an unfilled one as nothing', () => {
    const scene = open(
      studio({ layers: [{ fill: { type: 'solid', color: '#00ff00' } }, { name: 'Empty', fill: { type: 'none' } }] }),
    );

    expect(scene.transforms.get('layers.0')).toEqual({ x: 0, y: 0, scale: 80 });
    expect(subtree(scene, wrapper(scene, 0).id).some((item) => item.type === 'VECTOR')).toBe(true);
    expect(scene.items.map((item) => item.hasInk)).toEqual([true, false]);
  });

  it('preserves glass, gradients and blending when projecting graph edits', () => {
    const recipe: Recipe = {
      background: Clear,
      layers: [
        {
          src: Square,
          blendMode: 'plus-lighter',
          liquidGlass: { enabled: true },
          fill: {
            type: 'gradient',
            stops: [
              { offset: 0, color: '#000000' },
              { offset: 1, color: '#ffffff' },
            ],
          },
        },
      ],
    };
    const scene = open(studio(recipe));
    const wrapper = node(scene, scene.layerIds.get(0));
    scene.graph.updateNode(wrapper.id, { opacity: 0.5 });
    expect(scene.project(recipe)).toEqual({ ...recipe, layers: [{ ...recipe.layers?.[0], opacity: 50 }] });
  });
});
