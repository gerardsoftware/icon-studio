import type { KeylinePreset } from '#studio/keylines';
import { getKeylines } from '#studio/keylines';
import { inkOutline } from '#studio/layer-art';
import type { LayerSpec } from '@icon-studio/core/browser';
import { describe, expect, it } from 'vite-plus/test';

import {
  getLayerBox,
  alignSelection,
  intersects,
  marqueeBox,
  measureGaps,
  projectInk,
  placeGuide,
  rotateSelection,
  getNaturalScale,
  hitTest,
  listCanvasItems,
  layoutChanges,
  moveLayer,
  nudgeLayer,
  scaleLayerFromHandle,
  zoomAround,
} from '#studio/canvas-geometry';
import type { MoveModifiers, InkBounds, LayerBox, LayerMeasure } from '#studio/canvas-geometry';

// A 0.3-wide box centered on the artboard: left 0.35, center 0.5, right 0.65.
const Centered = { x: 0, y: 0, scale: 30 };
const CenteredBox = getLayerBox(Centered, null);
const Free: MoveModifiers = { bypassSnap: false, lockAxis: false, snap: { size: 400, rulers: [] } };

function inked(box: LayerBox): LayerMeasure {
  return { box, hasInk: true };
}

function boxAt(left: number, top: number, size: number): LayerBox {
  return getLayerBox({ x: (left + size / 2 - 0.5) * 100, y: (top + size / 2 - 0.5) * 100, scale: size * 100 }, null);
}

describe('getLayerBox', () => {
  it('fits the art by its longer side, scales it and offsets its center by percent', () => {
    const box = getLayerBox({ x: 10, y: -5, scale: 50 }, { width: 200, height: 100 });
    expect(box.width).toBeCloseTo(0.5);
    expect(box.height).toBeCloseTo(0.25);
    expect(box.left).toBeCloseTo(0.35);
    expect(box.top).toBeCloseTo(0.325);
  });

  it('projects the painted region into the art frame', () => {
    const box = getLayerBox({ x: 0, y: 0, scale: 50 }, null, { left: 0.5, top: 0.25, width: 0.5, height: 0.5 });
    expect(box.left).toBeCloseTo(0.5);
    expect(box.top).toBeCloseTo(0.375);
    expect(box.width).toBeCloseTo(0.25);
    expect(box.height).toBeCloseTo(0.25);
  });

  it('turns the frame about its center and boxes the turned ink', () => {
    const wide = getLayerBox({ x: 0, y: 0, scale: 100, rotation: 90 }, { width: 200, height: 100 });
    expect(wide.width).toBeCloseTo(0.5);
    expect(wide.height).toBeCloseTo(1);
    expect(wide.centerX).toBeCloseTo(0.5);
    expect(wide.centerY).toBeCloseTo(0.5);

    const corner = { left: 0.5, top: 0, width: 0.5, height: 0.5 };
    const quarter = getLayerBox({ x: 0, y: 0, scale: 100, rotation: 90 }, null, corner);
    expect(quarter.left).toBeCloseTo(0.5);
    expect(quarter.top).toBeCloseTo(0.5);
    expect(quarter.width).toBeCloseTo(0.5);

    const diamond = getLayerBox({ x: 0, y: 0, scale: 50, rotation: 45 }, null);
    expect(diamond.width).toBeCloseTo(Math.SQRT1_2);
    expect(diamond.centerX).toBeCloseTo(0.5);
  });
});

describe('getNaturalScale', () => {
  it('sizes art by its longer side against the 1024-point canvas, within the recipe bounds', () => {
    expect(getNaturalScale({ width: 512, height: 256 }, 80)).toBe(50);
    expect(getNaturalScale({ width: 8192, height: 8192 }, 80)).toBe(400);
    expect(getNaturalScale(null, 80)).toBe(80);
  });
});

describe('hitTest', () => {
  const layers: ReadonlyArray<LayerSpec> = [
    { name: 'Hidden', visible: false },
    { name: 'Glyph' },
    {
      type: 'group',
      name: 'Group',
      layers: [
        { name: 'Shown', layout: { x: -30 } },
        { name: 'Ghost', visible: false, layout: { x: 30 } },
      ],
    },
  ];
  const items = listCanvasItems(layers, (layer) =>
    inked(getLayerBox({ x: layer.layout?.x ?? 0, y: 0, scale: 20 }, null)),
  );

  it('skips hidden layers and picks the topmost visible one', () => {
    expect(hitTest(items, { x: 0.5, y: 0.5 })?.name).toBe('Glyph');
  });

  it('passes through the transparent margin of the art to the layer beneath', () => {
    const glint: InkBounds = { left: 0.4, top: 0.4, width: 0.2, height: 0.2 };
    const stacked = listCanvasItems([{ name: 'Glint' }, { name: 'Base' }], (layer) =>
      inked(
        layer.name === 'Glint'
          ? getLayerBox({ x: 0, y: 0, scale: 100 }, null, glint)
          : getLayerBox({ x: 0, y: 0, scale: 50 }, null),
      ),
    );
    expect(hitTest(stacked, { x: 0.3, y: 0.3 })?.name).toBe('Base');
    expect(hitTest(stacked, { x: 0.5, y: 0.5 })?.name).toBe('Glint');
  });

  it('passes through layers that paint nothing to the layer beneath', () => {
    const full = getLayerBox({ x: 0, y: 0, scale: 100 }, null);
    const stacked = listCanvasItems(
      [
        { name: 'Faded', opacity: 0 },
        { name: 'Transparent art' },
        { type: 'group', name: 'Faded group', opacity: 0, layers: [{ name: 'Child' }] },
        { type: 'group', name: 'Group of faded', layers: [{ name: 'Faded child', opacity: 0 }] },
        { name: 'Base' },
      ],
      (layer) => ({ box: full, hasInk: layer.name !== 'Transparent art' }),
    );

    expect(hitTest(stacked, { x: 0.5, y: 0.5 })?.name).toBe('Base');
    expect(stacked.filter((item) => item.hasInk).map((item) => item.name)).toEqual(['Base']);
  });

  it('boxes a group around its visible children only', () => {
    expect(hitTest(items, { x: 0.2, y: 0.5 })?.name).toBe('Group');
    expect(hitTest(items, { x: 0.8, y: 0.5 })).toBeNull();
  });
});

describe('moveLayer', () => {
  it('snaps the center to the artboard center and reports the guide', () => {
    const result = moveLayer(Centered, CenteredBox, { x: 0.01, y: 0.3 }, [], Free);
    expect(result.transform).toEqual({ x: 0, y: 30, scale: 30 });
    expect(result.guides).toEqual([{ axis: 'x', position: 0.5 }]);
  });

  it("snaps an edge to a sibling's edge", () => {
    const sibling = boxAt(0.7, 0.1, 0.1);
    const result = moveLayer(Centered, CenteredBox, { x: 0.04, y: 0.3 }, [sibling], Free);
    expect(result.transform.x).toBeCloseTo(5);
    expect(result.guides).toContainEqual({ axis: 'x', position: sibling.left });
  });

  it('moves freely with Alt held', () => {
    const result = moveLayer(Centered, CenteredBox, { x: 0.01, y: 0.3 }, [], { ...Free, bypassSnap: true });
    expect(result.transform).toEqual({ x: 1, y: 30, scale: 30 });
    expect(result.guides).toEqual([]);
  });

  it('locks to the axis of larger travel with Shift held', () => {
    const result = moveLayer(Centered, CenteredBox, { x: 0.2, y: 0.05 }, [], { ...Free, lockAxis: true });
    expect(result.transform).toEqual({ x: 20, y: 0, scale: 30 });
  });
});

describe('scaleLayerFromHandle', () => {
  const full: InkBounds = { left: 0, top: 0, width: 1, height: 1 };
  const start = { x: 0, y: 0, scale: 80 };
  const center = { x: 0, y: 0 };
  const grab = { x: 10, y: 0 };

  it('scales by the pointer distance from the center, rounded to half a percent', () => {
    expect(scaleLayerFromHandle(start, null, full, center, grab, { x: 15, y: 0 }).transform.scale).toBe(120);
    expect(scaleLayerFromHandle(start, null, full, center, grab, { x: 10.3, y: 0 }).transform.scale).toBe(82.5);
  });

  it('clamps to the recipe bounds', () => {
    expect(scaleLayerFromHandle(start, null, full, center, grab, { x: 1000, y: 0 }).transform.scale).toBe(400);
    expect(scaleLayerFromHandle(start, null, full, center, grab, { x: 0, y: 0 }).transform.scale).toBe(1);
  });

  it('keeps the center of off-center ink in place while the frame grows', () => {
    const ink: InkBounds = { left: 0.5, top: 0, width: 0.5, height: 0.5 };
    const before = { x: 0, y: 0, scale: 50 };
    const after = scaleLayerFromHandle(before, null, ink, center, grab, { x: 20, y: 0 }).transform;
    const from = getLayerBox(before, null, ink);
    const to = getLayerBox(after, null, ink);

    expect(after.scale).toBe(100);
    expect(to.width).toBeCloseTo(from.width * 2);
    expect(to.left + to.width / 2).toBeCloseTo(from.left + from.width / 2);
    expect(to.top + to.height / 2).toBeCloseTo(from.top + from.height / 2);
  });
});

describe('nudgeLayer', () => {
  it('keeps the quarter-percent precision of a fine nudge in both directions', () => {
    const start = { x: 0, y: 0, scale: 50 };

    expect(nudgeLayer(start, { x: 1, y: -1 }, 0.25)).toEqual({ x: 0.25, y: -0.25, scale: 50 });
    expect(nudgeLayer({ ...start, x: 10.25 }, { x: 1, y: 0 }, 0.25).x).toBe(10.5);
  });
});

describe('zoomAround', () => {
  it('keeps the point under the pointer in place and clamps the zoom', () => {
    expect(zoomAround({ zoom: 1, panX: 0, panY: 0 }, 2, { x: 100, y: 0 })).toEqual({ zoom: 2, panX: -100, panY: 0 });
    expect(zoomAround({ zoom: 1, panX: 0, panY: 0 }, 10, { x: 0, y: 0 }).zoom).toBe(3);
  });
});

describe('Mono canvas', () => {
  it('picks transparent color layers in Mono while respecting hidden layers and empty art', () => {
    const layers = [{ visible: false }, { opacity: 0 }, { name: 'Lower' }];
    const center = { x: 0.5, y: 0.5 };
    const artwork = inked(CenteredBox);
    const measure = () => artwork;
    expect(hitTest(listCanvasItems(layers, measure), center)?.index).toBe(2);
    expect(hitTest(listCanvasItems(layers, measure, true), center)?.index).toBe(1);
    expect(
      hitTest(
        listCanvasItems(layers, () => ({ box: CenteredBox, hasInk: false }), true),
        center,
      ),
    ).toBeNull();
  });

  it('only overrides the axes that a drag or resize changes', () => {
    const start = { x: 0, y: 2.25, scale: 100 };
    const box = getLayerBox(start, null);
    const moved = moveLayer(start, box, { x: 0.14, y: 0 }, [], Free).transform;
    expect(layoutChanges(start, moved)).toEqual({ x: 14 });
    const resized = scaleLayerFromHandle(
      start,
      null,
      { left: 0, top: 0, width: 1, height: 1 },
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 72, y: 72 },
    );
    expect(layoutChanges(start, resized.transform)).toEqual({ scale: 72 });
    expect(layoutChanges(start, nudgeLayer(start, { x: 0, y: 1 }, 1))).toEqual({ y: 3.25 });
  });
});

const place = (preset: KeylinePreset, position: number) =>
  placeGuide('x', position, [], { ...Free.snap, size: 1000, keylines: getKeylines(preset) }).position;

describe('visible keylines', () => {
  const grid = { ...Free, snap: { ...Free.snap, keylines: getKeylines('PWA') } };
  it('aligns ruler guides with Apple construction lines, Android viewport edges and favicon pixels', () => {
    expect(place('Apple', 0.627)).toBe(5 / 8);
    for (const radius of [102, 256, 410]) {
      expect(place('Apple', 0.5 + radius / 1024 + 0.002)).toBe(0.5 + radius / 1024);
    }
    expect(place('Android', 0.165)).toBeCloseTo(18 / 108);
    expect(place('Android', 0.195)).toBeCloseTo(21 / 108);
    for (let i = 1; i < 16; i++) {
      expect(place('Favicon', i / 16 + 0.003)).toBe(i / 16);
    }
    expect(place('Basic', 0.627)).not.toBe(5 / 8);
    expect(place('PWA', 0.977)).toBe(Math.round(0.977 * 1024) / 1024);
  });
  it('keeps the Android circle at 66 dp in a cropped 72 dp launcher viewport', () => {
    const scale = 0.8;
    const keylines = getKeylines('Android', 0, 0, 108 / 72 / scale);
    const edge = placeGuide('x', 0.5 + 33 / 72 / scale + 0.003, [], { ...Free.snap, keylines });
    expect((edge.position - 0.5) * scale).toBeCloseTo(33 / 72);
  });
  it('snaps separately to custom horizontal and vertical margins', () => {
    const snap = { ...Free.snap, keylines: getKeylines('Custom', 10, 20) };
    expect(moveLayer(Centered, CenteredBox, { x: 0.246, y: -0.151 }, [], { ...Free, snap }).transform).toMatchObject({
      x: 25,
      y: -15,
    });
    expect(placeGuide('y', 0.205, [], snap).position).toBe(0.2);
    expect(placeGuide('x', 0.205, [], snap).position).not.toBe(0.2);
  });
  it('snaps edges within six screen pixels only while the grid is visible and respects Alt', () => {
    const delta = { x: 0.24, y: 0 };
    const move = (options: typeof Free) => moveLayer(Centered, CenteredBox, delta, [], options).transform.x;
    expect(move(grid)).toBe(25);
    expect(move(Free)).toBe(24);
    expect(move({ ...grid, snap: { ...grid.snap, size: 1000 } })).toBe(24);
    expect(move({ ...grid, bypassSnap: true })).toBe(24);
  });
  it('aligns the center to diagonals and circular guides, preserving axis lock', () => {
    const small = { x: 0, y: 0, scale: 4 };
    const box = getLayerBox(small, null);
    const move = (x: number, y: number, lockAxis = false) =>
      moveLayer(small, box, { x, y }, [], { ...grid, lockAxis, snap: { ...grid.snap, keylines: getKeylines('Basic') } })
        .transform;
    expect(move(0.11, 0.114)).toMatchObject({ x: 11.2, y: 11.2 });
    const onRing = moveLayer(small, box, { x: 0.241, y: 0.323 }, [], grid).transform;
    expect(Math.hypot(onRing.x, onRing.y)).toBeCloseTo(40, 1);
    expect(move(0.11, 0.114, true).x).toBe(0);
  });
  it('snaps a uniform resize to the Android viewport without rounding it to half-percent steps', () => {
    const start = { x: 0, y: 0, scale: 72 };
    const resize = (size?: number) =>
      scaleLayerFromHandle(
        start,
        null,
        { left: 0, top: 0, width: 1, height: 1 },
        { x: 0, y: 0 },
        { x: 144, y: 144 },
        { x: 135, y: 135 },
        size
          ? { ...grid.snap, keylines: getKeylines('Android'), box: getLayerBox(start, null), size, siblings: [] }
          : undefined,
      ).transform;
    expect(resize(400)).toEqual({ x: 0, y: 0, scale: 66.667 });
    expect(resize().scale).toBe(67.5);
    expect(resize(2000).scale).toBe(67.5);
  });
});

describe('selection tools', () => {
  it('bounds rotated ink without counting the empty corners of a cross', () => {
    const alpha = Uint8Array.of(0, 255, 0, 255, 255, 255, 0, 255, 0);
    const box = projectInk(inkOutline(alpha, 3), boxAt(0, 0, 1), 45);
    expect(box?.width).toBeCloseTo((2 * Math.SQRT2) / 3);
    expect(box?.height).toBeCloseTo(box?.width ?? 0);
    expect(box?.centerX).toBeCloseTo(0.5);
  });

  it('keeps off-center ink fixed when rotating through successive edits', () => {
    const art = { x: 0, y: 0, scale: 100 };
    const ink = { left: 0.7, top: 0.2, width: 0.2, height: 0.2 };
    const box = getLayerBox(art, null, ink);
    const turn = rotateSelection({ box, members: new Map([[1, art]]) }, 90).get(1);
    expect(turn).toMatchObject({ rotation: 90, x: 10, y: -50 });
    if (!turn) {
      throw new Error('missing transform');
    }
    const restore = rotateSelection(
      { box: boxAt(0.1, 0.1, 0.4), pivot: { x: box.centerX, y: box.centerY }, members: new Map([[1, turn]]) },
      -90,
    );
    expect(restore.get(1)).toMatchObject({ ...art, rotation: 0 });
  });

  it('aligns loose layers inside the selection and folders against the canvas', () => {
    const a = { x: -20, y: 0, scale: 20 };
    const b = { x: 20, y: 0, scale: 20 };
    const frame = {
      box: marqueeBox({ x: 0.8, y: 0.6 }, { x: 0.2, y: 0.4 }),
      members: new Map([
        [0, a],
        [2, b],
      ]),
    };
    const boxes = new Map([
      [0, getLayerBox(a, null)],
      [2, getLayerBox(b, null)],
    ]);
    const left = { type: 'align', alignment: 'left' } as const;
    expect(alignSelection(frame, boxes, left, false).get(2)?.x).toBe(-20);
    expect(alignSelection(frame, boxes, left, true).get(2)?.x).toBe(0);
    const fit = alignSelection(frame, boxes, { type: 'align', alignment: 'fit' }, true);
    expect(fit.get(0)?.x).toBeCloseTo(-100 / 3);
    expect(fit.get(2)?.scale).toBeCloseTo(100 / 3);
  });

  it('selects partial intersections and measures only the nearest facing edge', () => {
    const box = marqueeBox({ x: 0.4, y: 0.4 }, { x: 0.2, y: 0.2 });
    expect(intersects(box, CenteredBox)).toBe(true);
    expect(intersects(box, boxAt(0.4, 0.4, 0.1))).toBe(false);
    expect(measureGaps(box, [boxAt(0.8, 0.2, 0.1), boxAt(0.6, 0.2, 0.1), boxAt(0.5, 0.5, 0.2)])).toMatchObject([
      { axis: 'x', start: 0.4, end: 0.6 },
    ]);
  });
});

describe('rulers and smart guides', () => {
  const vertical = { axis: 'x', position: 755 / 1024 } as const;
  const horizontal = { axis: 'y', position: 381 / 1024 } as const;
  const snap = { size: 800, rulers: [vertical, horizontal] };
  const delta = { x: 0.082, y: -0.123 };
  it('aligns an edge and a center simultaneously without rounding away guide coordinates', () => {
    const result = moveLayer(Centered, CenteredBox, delta, [], { ...Free, snap });
    const box = getLayerBox(result.transform, null);
    expect(box.left + box.width).toBeCloseTo(vertical.position, 5);
    expect(box.centerY).toBeCloseTo(horizontal.position, 5);
    expect(result.guides).toEqual([vertical, horizontal]);
  });
  it('ignores hidden rulers, bypassed snaps and guides beyond six screen pixels', () => {
    for (const options of [Free, { ...Free, snap, bypassSnap: true }, { ...Free, snap: { ...snap, size: 1600 } }]) {
      const result = moveLayer(Centered, CenteredBox, delta, [], options);
      expect(result.guides).toEqual([]);
      expect(result.transform).toMatchObject({ x: 8.2, y: -12.3 });
    }
  });
  it('prioritizes explicit guides over nearby layer edges for both moving and scaling', () => {
    const siblings = [boxAt(0.732, 0.3, 0.1)];
    const moved = moveLayer(Centered, CenteredBox, delta, siblings, { ...Free, snap });
    expect(moved.guides).toContainEqual(vertical);
    const start = { x: 0, y: 0 };
    const resized = scaleLayerFromHandle(
      Centered,
      null,
      { left: 0, top: 0, width: 1, height: 1 },
      start,
      { x: 150, y: 150 },
      { x: 232, y: 232 },
      { ...snap, box: CenteredBox, siblings },
    );
    expect(resized.guides).toContainEqual(vertical);
    const box = getLayerBox(resized.transform, null);
    expect(box.left + box.width).toBeCloseTo(vertical.position, 5);
  });
  it('places guides at layer centers or exact artboard pixels when snapping is bypassed', () => {
    expect(placeGuide('x', 0.506, [], snap).position).toBe(0.5);
    expect(placeGuide('x', 0.506, []).position).toBe(518 / 1024);
    expect(placeGuide('y', 0.352, [CenteredBox], snap).position).toBeCloseTo(0.35);
  });
  it('reports only contacts with the chosen preset', () => {
    const small = { x: 0, y: 0, scale: 4 };
    const box = getLayerBox(small, null);
    const move = (preset: 'Basic' | 'PWA', x: number, y: number) =>
      moveLayer(small, box, { x, y }, [], { ...Free, snap: { ...Free.snap, keylines: getKeylines(preset) } }).guides;
    expect(move('Basic', 0.11, 0.114)).toEqual([{ axis: 'diagonal', position: 1 }]);
    expect(move('PWA', 0.11, 0.114)).toEqual([]);
    expect(move('PWA', 0.241, 0.323)).toEqual([{ axis: 'ring', position: 0.4 }]);
    expect(move('Basic', 0.241, 0.323)).toEqual([]);
  });
  it('balances the gaps between facing layers and shows both distances', () => {
    const start = { x: 0, y: 0, scale: 10 };
    const siblings = [boxAt(0.05, 0.45, 0.1), boxAt(0.65, 0.45, 0.1), boxAt(0.25, 0.05, 0.1)];
    const moved = moveLayer(start, getLayerBox(start, null), { x: -0.09, y: 0 }, siblings, Free);
    expect(moved.transform.x).toBe(-10);
    const gaps = measureGaps(getLayerBox(moved.transform, null), siblings).filter((g) => g.axis === 'x');
    expect(gaps).toHaveLength(2);
    for (const gap of gaps) {
      expect(gap.end - gap.start).toBeCloseTo(0.2);
    }
  });
});
