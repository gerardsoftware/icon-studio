// Pure geometry for the interactive canvas: where each layer sits on the artboard, which layer a point hits, and
// how drags, corner handles and arrow keys change a layer's layout. Positions are fractions of the artboard
// (0 to 1, origin top left); layouts use the recipe's units (`x`, `y` and `scale` in percent).
//
// Rotation, scaling, bounds and line snapping use OpenPencil's scene-graph math. Keylines (rings and diagonals),
// equal spacing and snapping a handle's scale ratio are specific to icons and stay here.

import type { ImageLayerSpec, LayerSpec } from '@icon-studio/core/browser';
import {
  computeBounds,
  coordinateBounds,
  degToRad,
  transformedRectBounds,
  visualBoundsToRect,
} from '@open-pencil/scene-graph/geometry';
import type { VisualBounds } from '@open-pencil/scene-graph/geometry';
import Matrix from '@open-pencil/scene-graph/matrix';
import type { Rect } from '@open-pencil/scene-graph/primitives';
import type { Keylines } from '#studio/keylines';
import { snapToLines } from '#studio/snap-lines';

/** A layer's recipe layout with every value filled in. */
export interface LayerTransform {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly rotation?: number;
}

/** A layer's box on the artboard, in artboard fractions. */
export interface LayerBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
}

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

/** The art's visible (non-transparent) part, as fractions of its own frame (0 to 1, origin top left). */
export interface InkBounds {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** What a measured image paints: its ink bounds, or `'empty'` when every pixel is transparent. */
export type ArtInk = InkBounds | 'empty';

/** A layer's box, and whether it paints anything a pointer could pick or a drag could snap to. */
export interface LayerMeasure {
  readonly box: LayerBox;
  readonly hasInk: boolean;
}

/** A top-level layer as the canvas sees it. */
export interface CanvasItem {
  /** Index in the recipe's top-level `layers`, top first. */
  readonly index: number;
  readonly name: string;
  readonly visible: boolean;
  /** Groups have no layout of their own, so only image layers move or scale. */
  readonly isGroup: boolean;
  readonly box: LayerBox;
  /** False for a layer that paints nothing (zero opacity, transparent art): clicks pass through, drags ignore it. */
  readonly hasInk: boolean;
}

export type GuideAxis = 'x' | 'y';

/** A snap line: a vertical line at `position` for `x`, horizontal for `y`. */
export interface SnapGuide {
  readonly axis: GuideAxis;
  readonly position: number;
}

export type SnapMark = SnapGuide | { readonly axis: 'ring' | 'diagonal'; readonly position: number };

export interface SnapOptions {
  /** Width of the recipe frame in CSS pixels, after zoom and launcher scaling. */
  readonly size: number;
  readonly keylines?: Keylines;
  readonly rulers: ReadonlyArray<SnapGuide>;
}

export interface MoveModifiers {
  /** Turns snapping off. */
  readonly bypassSnap: boolean;
  readonly snap: SnapOptions;
  /** Keeps the move on the axis with the larger travel. */
  readonly lockAxis: boolean;
}

export interface MoveResult {
  readonly transform: LayerTransform;
  readonly guides: ReadonlyArray<SnapMark>;
}

export interface CanvasView {
  readonly zoom: number;
  /** Offset of the artboard center from the viewport center, in CSS pixels. */
  readonly panX: number;
  readonly panY: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export const MinZoom = 0.35;
export const MaxZoom = 3;
export const DefaultView: CanvasView = { zoom: 1, panX: 0, panY: 0 };
const GuidePixels = 6;
export const MinLayerScale = 1;
export const MaxLayerScale = 400;
/** The recipe schema bounds `x` and `y` to this many percent either way. */
export const MaxLayerOffset = 512;
const ScaleStep = 0.5;
const OffsetPrecision = 10;
/** Nudged offsets round to 0.01%, so the 0.25% fine nudge keeps its quarter steps. */
const NudgePrecision = 100;
const Percent = 100;
const ArtboardCenter = 0.5;

export const CanvasPoints = 1024;
const ScalePrecision = 1000;

export const NudgeSteps = { normal: 1, coarse: 5, fine: 0.25 } as const;
/** Ink bounds for art that is unmeasured or fully transparent: the whole frame. */
export const FullInk: InkBounds = { left: 0, top: 0, width: 1, height: 1 };

/** Liquid Composer's `naturalScale`: the art's longer side relative to the 1024-point canvas, else `fallback`. */
export function getNaturalScale(size: ImageSize | null, fallback: number): number {
  if (!size || !(size.width > 0 && size.height > 0)) {
    return fallback;
  }
  const scale =
    Math.round((Math.max(size.width, size.height) / CanvasPoints) * Percent * ScalePrecision) / ScalePrecision;
  return Math.min(MaxLayerScale, Math.max(MinLayerScale, scale));
}

/** The layout a layer renders with: its own values, else `defaultScale` and a centered position. */
export function getLayerTransform(layer: ImageLayerSpec, defaultScale: number): LayerTransform {
  return {
    x: layer.layout?.x ?? 0,
    y: layer.layout?.y ?? 0,
    scale: layer.layout?.scale ?? defaultScale,
    rotation: layer.layout?.rotation,
  };
}

/**
 * The art's visible box, with the core renderer's math: the art is fitted into the artboard, then scaled about
 * the artboard center and offset by `x` and `y` percent. Art of unknown size fills the artboard before scaling.
 * `ink` narrows the box to the art's visible pixels, so an accent drawn in one corner of a full-canvas SVG gets a
 * box around the accent instead of the whole canvas.
 */
export function getLayerBox(transform: LayerTransform, size: ImageSize | null, ink: InkBounds = FullInk): LayerBox {
  const fit = getFitSize(size);
  const scale = transform.scale / Percent;
  const frameWidth = fit.width * scale;
  const frameHeight = fit.height * scale;
  const frameLeft = ArtboardCenter + transform.x / Percent - frameWidth / 2;
  const frameTop = ArtboardCenter + transform.y / Percent - frameHeight / 2;
  const inkRect: Rect = {
    x: frameLeft + ink.left * frameWidth,
    y: frameTop + ink.top * frameHeight,
    width: ink.width * frameWidth,
    height: ink.height * frameHeight,
  };
  if (transform.rotation) {
    // The renderer turns the frame about its center.
    const turn = Matrix.rotated(degToRad(transform.rotation), frameLeft + frameWidth / 2, frameTop + frameHeight / 2);
    return fromBounds(transformedRectBounds(turn, inkRect));
  }
  return fromRect(inkRect);
}

/** The smallest box around `boxes`, or `null` when there are none. */
export function getUnionBox(boxes: ReadonlyArray<LayerBox>): LayerBox | null {
  if (boxes.length === 0) {
    return null;
  }
  return fromRect(computeBounds(boxes.map(toRect)));
}

/** The topmost visible, inked item whose box contains `point`, or `null`. `items` are top first, as in the recipe. */
export function hitTest(
  items: ReadonlyArray<CanvasItem>,
  point: Point,
  paints?: (item: CanvasItem) => boolean,
): CanvasItem | null {
  return items.find((item) => isPickable(item) && containsPoint(item.box, point) && (!paints || paints(item))) ?? null;
}

/** Whether a pointer can pick `item` and a drag can snap to it: it is shown and paints something. */
export function isPickable(item: CanvasItem): boolean {
  return item.visible && item.hasInk;
}

/**
 * Moves a layer by `delta` artboard fractions from where the drag started. Unless bypassed, the box's edges and
 * center snap to the artboard center and to the edges and centers of `siblings`.
 */
export function moveLayer(
  start: LayerTransform,
  startBox: LayerBox,
  delta: Point,
  siblings: ReadonlyArray<LayerBox>,
  modifiers: MoveModifiers,
): MoveResult {
  const locked = modifiers.lockAxis ? lockToAxis(delta) : delta;
  if (modifiers.bypassSnap) {
    return { transform: offsetTransform(start, locked), guides: [] };
  }
  const moved = translateBox(startBox, locked);
  const { snap } = modifiers;
  const threshold = GuidePixels / snap.size;
  const guides: Array<SnapMark> = [];
  const snapped = { ...locked };
  let spaced = false;
  for (const axis of ['x', 'y'] as const) {
    if (modifiers.lockAxis && locked[axis] === 0) {
      continue;
    }
    const bounds = toRect(moved);
    const match =
      snapToLines(bounds, axis, rulerPositions(snap, axis), threshold) ??
      snapToLines(bounds, axis, getTargets(siblings, axis, moved, snap), threshold);
    if (match) {
      snapped[axis] += match.shift;
      guides.push({ axis, position: match.position });
    } else {
      const shift = equalSpacing(moved, siblings, axis);
      if (Math.abs(shift) <= threshold) {
        snapped[axis] += shift;
        spaced = true;
      }
    }
  }
  if (snap.keylines && !modifiers.lockAxis && !guides.length && !spaced) {
    const projection = centerOnGuide(moved, threshold, snap.keylines);
    if (projection) {
      snapped.x += projection.shift.x;
      snapped.y += projection.shift.y;
      guides.push(projection.mark);
    }
  }
  return { transform: offsetTransform(start, snapped, guides.length > 0 || spaced), guides };
}

/**
 * The layout a corner handle sets. The scale is the start scale times how far the pointer moved from the visible
 * box's center (`center`, in the same units as the pointer) relative to where the drag started. The renderer
 * scales about the art's frame center, so art whose ink sits off that center (an accent in a corner) would drift;
 * the offset is corrected so the ink's center stays where it was.
 */
export function scaleLayerFromHandle(
  start: LayerTransform,
  size: ImageSize | null,
  ink: InkBounds,
  center: Point,
  startPointer: Point,
  pointer: Point,
  options?: SnapOptions & { readonly box: LayerBox; readonly siblings: ReadonlyArray<LayerBox> },
): MoveResult {
  const startDistance = Math.hypot(startPointer.x - center.x, startPointer.y - center.y);
  if (startDistance === 0) {
    return { transform: start, guides: [] };
  }
  const ratio = Math.hypot(pointer.x - center.x, pointer.y - center.y) / startDistance;
  const snapped = options && snapScale(options.box, ratio, options, options.siblings);
  const target = snapped && Math.round(snapped.ratio * start.scale * ScalePrecision) / ScalePrecision;
  const valid = target !== undefined && target >= MinLayerScale && target <= MaxLayerScale;
  const scale = valid ? target : clampScale(start.scale * ratio);
  const fit = getFitSize(size);
  // The ink center's offset from the frame center at 100% scale, in artboard fractions.
  const inkOffsetX = (ink.left + ink.width / 2 - ArtboardCenter) * fit.width;
  const inkOffsetY = (ink.top + ink.height / 2 - ArtboardCenter) * fit.height;
  const shrink = (start.scale - scale) / Percent;
  const offset = rotatePoint({ x: inkOffsetX, y: inkOffsetY }, start.rotation ?? 0);
  const precision = valid ? 10_000 : OffsetPrecision;
  return {
    transform: {
      ...start,
      scale,
      x: adjustedOffset(start.x, shrink * offset.x * Percent, precision),
      y: adjustedOffset(start.y, shrink * offset.y * Percent, precision),
    },
    guides: valid ? (snapped?.guides ?? []) : [],
  };
}

/** Rounds `scale` to the nearest half percent inside the recipe's bounds. */
export function clampScale(scale: number): number {
  const rounded = Math.round(scale / ScaleStep) * ScaleStep;
  return Math.min(MaxLayerScale, Math.max(MinLayerScale, rounded));
}

/** Moves a layer by `step` percent along an arrow key's direction. */
export function nudgeLayer(transform: LayerTransform, direction: Point, step: number): LayerTransform {
  return {
    ...transform,
    x: adjustedOffset(transform.x, direction.x * step, NudgePrecision),
    y: adjustedOffset(transform.y, direction.y * step, NudgePrecision),
  };
}

export function clampZoom(zoom: number): number {
  return Math.min(MaxZoom, Math.max(MinZoom, zoom));
}

/** Zooms to `zoom` while keeping the artboard point under `anchor` (relative to the viewport center) in place. */
export function zoomAround(view: CanvasView, zoom: number, anchor: Point): CanvasView {
  const next = clampZoom(zoom);
  const ratio = next / view.zoom;
  const pan = Matrix.mapPoint(Matrix.scaled(ratio, ratio, anchor.x, anchor.y), { x: view.panX, y: view.panY });
  return { zoom: next, panX: pan.x, panY: pan.y };
}

/** Preserve inheritance on every axis the gesture left untouched. */
export function layoutChanges(start: LayerTransform, end: LayerTransform) {
  return {
    ...(end.x !== start.x && { x: end.x }),
    ...(end.y !== start.y && { y: end.y }),
    ...(end.scale !== start.scale && { scale: end.scale }),
    ...((end.rotation ?? 0) !== (start.rotation ?? 0) && { rotation: end.rotation ?? 0 }),
  };
}

/** The HUD text for a drag or a scale. */
export function formatTransform(transform: LayerTransform, mode: 'move' | 'scale' | 'rotate'): string {
  if (mode === 'rotate') {
    return `${formatNumber(transform.rotation ?? 0)}°`;
  }
  if (mode === 'scale') {
    return `Scale: ${formatNumber(transform.scale)}%`;
  }
  return `X: ${transform.x.toFixed(1)}% · Y: ${transform.y.toFixed(1)}%`;
}

/**
 * Lists the top-level layers for the canvas: an image layer's own box, a group's box around its children. A
 * layer at zero opacity has no ink unless rendering a monochrome mask; a group's box surrounds its inked children, or all its shown ones if none is.
 */
export function listCanvasItems(
  layers: ReadonlyArray<LayerSpec>,
  measure: (layer: ImageLayerSpec, path: string) => LayerMeasure,
  ignoreOpacity = false,
): ReadonlyArray<CanvasItem> {
  return layers.flatMap((layer, index): ReadonlyArray<CanvasItem> => {
    const name = layer.name ?? `Layer ${index + 1}`;
    const visible = layer.visible !== false;
    const isOpaque = ignoreOpacity || (layer.opacity ?? 100) > 0;
    if (layer.type !== 'group') {
      const art = measure(layer, `layers.${index}`);
      return [{ index, name, visible, isGroup: false, box: art.box, hasInk: isOpaque && art.hasInk }];
    }
    const children = (layer.layers ?? [])
      .map((child, childIndex) => ({ child, art: measure(child, `layers.${index}.layers.${childIndex}`) }))
      .filter(({ child }) => child.visible !== false);
    const inked = children.filter(({ child, art }) => art.hasInk && (ignoreOpacity || (child.opacity ?? 100) > 0));
    const box = getUnionBox(inked.map(({ art }) => art.box)) ?? getUnionBox(children.map(({ art }) => art.box));
    const hasInk = isOpaque && inked.length > 0;
    return box ? [{ index, name, visible, isGroup: true, box, hasInk }] : [];
  });
}

/** The art's frame at 100% scale: fitted into the artboard by its longer side, or the whole artboard if unknown. */
function getFitSize(size: ImageSize | null): ImageSize {
  if (!size || !(size.width > 0 && size.height > 0)) {
    return { width: 1, height: 1 };
  }
  const longest = Math.max(size.width, size.height);
  return { width: size.width / longest, height: size.height / longest };
}

function containsPoint(box: LayerBox, point: Point) {
  return (
    point.x >= box.left && point.x <= box.left + box.width && point.y >= box.top && point.y <= box.top + box.height
  );
}

function toBox(left: number, top: number, width: number, height: number): LayerBox {
  return { left, top, width, height, centerX: left + width / 2, centerY: top + height / 2 };
}

function toRect(box: LayerBox): Rect {
  return { x: box.left, y: box.top, width: box.width, height: box.height };
}

function fromRect(rect: Rect): LayerBox {
  return toBox(rect.x, rect.y, rect.width, rect.height);
}

function fromBounds(bounds: VisualBounds): LayerBox {
  return fromRect(visualBoundsToRect(bounds));
}

function translateBox(box: LayerBox, delta: Point): LayerBox {
  return toBox(box.left + delta.x, box.top + delta.y, box.width, box.height);
}

function lockToAxis(delta: Point): Point {
  return Math.abs(delta.x) >= Math.abs(delta.y) ? { x: delta.x, y: 0 } : { x: 0, y: delta.y };
}

function getAnchors(box: LayerBox, axis: GuideAxis): readonly [number, number, number] {
  return axis === 'x' ? [box.left, box.centerX, box.left + box.width] : [box.top, box.centerY, box.top + box.height];
}

function rulerPositions(options: SnapOptions, axis: GuideAxis) {
  return options.rulers.filter((guide) => guide.axis === axis).map((guide) => guide.position);
}

// A ring's extrema only touch artwork spanning its center.
function getTargets(siblings: ReadonlyArray<LayerBox>, axis: GuideAxis, box: LayerBox, options: SnapOptions) {
  const targets = [0, ArtboardCenter, 1, ...siblings.flatMap((sibling) => getAnchors(sibling, axis))];
  if (options.keylines) {
    const [near, , far] = getAnchors(box, axis === 'x' ? 'y' : 'x');
    const distance = Math.max(near - ArtboardCenter, ArtboardCenter - far, 0);
    const { frame } = options.keylines;
    if (distance <= frame / 2) {
      targets.push(...options.keylines[axis]);
      if (frame !== 1) {
        targets.push(ArtboardCenter - frame / 2, ArtboardCenter + frame / 2);
      }
    }
    if (!distance) {
      for (const radius of options.keylines.radii) {
        targets.push(ArtboardCenter - radius, ArtboardCenter + radius);
      }
    }
  }
  return targets;
}

export function placeGuide(
  axis: GuideAxis,
  position: number,
  siblings: ReadonlyArray<LayerBox>,
  options?: SnapOptions,
): SnapGuide {
  const point = { x: axis === 'x' ? position : 0, y: axis === 'y' ? position : 0, width: 0, height: 0 };
  const match =
    options &&
    snapToLines(point, axis, getTargets(siblings, axis, toBox(0, 0, 1, 1), options), GuidePixels / options.size);
  return { axis, position: match?.position ?? Math.round(position * CanvasPoints) / CanvasPoints };
}

// Prefer edge alignment. When both axes are free, project the center onto the nearest diagonal or ring.
function centerOnGuide(box: LayerBox, threshold: number, keylines: Keylines) {
  const x = box.centerX - ArtboardCenter;
  const y = box.centerY - ArtboardCenter;
  const distance = Math.hypot(x, y);
  if (Math.max(Math.abs(x), Math.abs(y)) > keylines.frame / 2 || !distance) {
    return null;
  }
  const diagonal = Math.sign(x * y) || 1;
  const delta = keylines.diagonals ? (diagonal * y - x) / 2 : Infinity;
  let shift = { x: delta, y: -diagonal * delta };
  let mark: SnapMark = { axis: 'diagonal', position: diagonal };
  for (const radius of keylines.radii) {
    if (Math.abs(radius - distance) < Math.hypot(shift.x, shift.y)) {
      const factor = radius / distance - 1;
      shift = { x: x * factor, y: y * factor };
      mark = { axis: 'ring', position: radius };
    }
  }
  return Math.hypot(shift.x, shift.y) <= threshold ? { shift, mark } : null;
}

/** A single scale can align multiple edges. Report every contact at the winning scale. */
function snapScale(box: LayerBox, ratio: number, options: SnapOptions, siblings: ReadonlyArray<LayerBox>) {
  const halfWidth = box.width / 2;
  const halfHeight = box.height / 2;
  const travel = Math.hypot(halfWidth, halfHeight);
  const threshold = GuidePixels / options.size;
  let best: { ratio: number; guides: Array<SnapMark> } | undefined;
  let nearest = threshold;
  function consider(candidate: number, mark: SnapMark, speed = travel) {
    // Avoid pulling the handle a long way when the layer is tall and narrow.
    const gap = Math.abs(candidate - ratio) * Math.max(speed, travel / 2);
    if (!(candidate > 0 && gap <= threshold)) {
      return;
    }
    if (best && Math.abs(best.ratio - candidate) < 1e-8) {
      if (!best.guides.some((g) => g.axis === mark.axis && g.position === mark.position)) {
        best.guides.push(mark);
      }
    } else if (gap <= nearest) {
      nearest = gap;
      best = { ratio: candidate, guides: [mark] };
    }
  }
  const scaled = toBox(
    box.centerX - halfWidth * ratio,
    box.centerY - halfHeight * ratio,
    box.width * ratio,
    box.height * ratio,
  );
  function edges(axis: GuideAxis, targets: ReadonlyArray<number>) {
    const center = axis === 'x' ? box.centerX : box.centerY;
    const half = axis === 'x' ? halfWidth : halfHeight;
    for (const position of targets) {
      consider(Math.abs(position - center) / half, { axis, position }, half);
    }
  }
  for (const axis of ['x', 'y'] as const) {
    edges(axis, rulerPositions(options, axis));
  }
  if (best) {
    return best;
  }
  for (const axis of ['x', 'y'] as const) {
    edges(axis, getTargets(siblings, axis, scaled, options));
  }
  if (!options.keylines || best) {
    return best;
  }
  // A corner touching a circular guide solves |center + ratio * corner|² = radius².
  const x = box.centerX - ArtboardCenter;
  const y = box.centerY - ArtboardCenter;
  for (const dx of [-halfWidth, halfWidth]) {
    for (const dy of [-halfHeight, halfHeight]) {
      if (options.keylines.diagonals) {
        consider((y - x) / (dx - dy), { axis: 'diagonal', position: 1 });
        consider(-(x + y) / (dx + dy), { axis: 'diagonal', position: -1 });
      }
      const dot = x * dx + y * dy;
      for (const radius of options.keylines.radii) {
        const root = Math.sqrt(dot * dot - travel * travel * (x * x + y * y - radius * radius));
        consider((-dot - root) / (travel * travel), { axis: 'ring', position: radius });
        consider((-dot + root) / (travel * travel), { axis: 'ring', position: radius });
      }
    }
  }
  return best;
}

function offsetTransform(start: LayerTransform, delta: Point, snapped = false): LayerTransform {
  const precision = snapped ? 10_000 : OffsetPrecision;
  return {
    ...start,
    x: adjustedOffset(start.x, delta.x * Percent, precision),
    y: adjustedOffset(start.y, delta.y * Percent, precision),
  };
}

function adjustedOffset(start: number, delta: number, precision = OffsetPrecision) {
  if (delta === 0) {
    return start;
  }
  // Adding 0 turns -0 into 0, so a layer snapped back to center saves as a plain 0.
  return clampOffset(Math.round((start + delta) * precision) / precision + 0);
}

function clampOffset(value: number) {
  return Math.min(MaxLayerOffset, Math.max(-MaxLayerOffset, value));
}

function formatNumber(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export interface SelectionFrame {
  readonly pivot?: Point;
  readonly box: LayerBox;
  readonly members: ReadonlyMap<number, LayerTransform>;
}

/** Apply one uniform scale about the visible selection center, even when each shape has off-center ink. */
export function transformSelection(frame: SelectionFrame, transform: LayerTransform) {
  const centerX = (frame.box.centerX - 0.5) * Percent;
  const centerY = (frame.box.centerY - 0.5) * Percent;
  let factor = transform.scale / Percent;
  for (const member of frame.members.values()) {
    factor = Math.min(MaxLayerScale / member.scale, Math.max(MinLayerScale / member.scale, factor));
  }
  // Scale each origin about the selection center, then move it with the selection.
  const place = Matrix.multiply(
    Matrix.translated(transform.x, transform.y),
    Matrix.scaled(factor, factor, centerX, centerY),
  );
  const layouts = new Map<number, LayerTransform>();
  for (const [index, member] of frame.members) {
    const origin = Matrix.mapPoint(place, member);
    layouts.set(index, {
      ...member,
      x: clampOffset(origin.x),
      y: clampOffset(origin.y),
      scale: Math.min(MaxLayerScale, Math.max(MinLayerScale, member.scale * factor)),
    });
  }
  return layouts;
}

export type CanvasCommand =
  | {
      readonly type: 'align';
      readonly alignment: 'left' | 'center-x' | 'right' | 'top' | 'center-y' | 'bottom' | 'fit';
    }
  | { readonly type: 'rotate-selection'; readonly degrees: number; readonly absolute?: boolean };

/** Turns `point` by `degrees` about the origin, clockwise on screen. */
export function rotatePoint({ x, y }: Point, degrees: number): Point {
  return Matrix.mapPoint(Matrix.rotated(degToRad(degrees)), { x, y });
}

/** Rotate each source frame about the selection ink center. Its own origin may be in a transparent margin. */
export function rotateSelection(frame: SelectionFrame, degrees: number) {
  const x = ((frame.pivot?.x ?? frame.box.centerX) - 0.5) * Percent;
  const y = ((frame.pivot?.y ?? frame.box.centerY) - 0.5) * Percent;
  const turn = Matrix.rotated(degToRad(degrees), x, y);
  const rotated = new Map<number, LayerTransform>();
  for (const [index, member] of frame.members) {
    const origin = Matrix.mapPoint(turn, member);
    const angle = (member.rotation ?? 0) + degrees;
    rotated.set(index, {
      ...member,
      rotation: Math.abs(angle) > 360 ? angle % 360 : angle,
      x: adjustedOffset(member.x, origin.x - member.x, 10_000),
      y: adjustedOffset(member.y, origin.y - member.y, 10_000),
    });
  }
  return rotated;
}

export function alignSelection(
  frame: SelectionFrame,
  boxes: ReadonlyMap<number, LayerBox>,
  command: CanvasCommand,
  asUnit: boolean,
) {
  if (command.type === 'rotate-selection') {
    return rotateSelection(frame, command.degrees);
  }
  const { alignment } = command;
  const { box } = frame;
  if (alignment === 'fit') {
    return transformSelection(frame, {
      x: (0.5 - box.centerX) * Percent,
      y: (0.5 - box.centerY) * Percent,
      scale: Percent / Math.max(box.width, box.height),
    });
  }
  const unit = asUnit || frame.members.size === 1;
  const target = unit ? toBox(0, 0, 1, 1) : box;
  const result = new Map<number, LayerTransform>();
  for (const [index, member] of frame.members) {
    const item = unit ? box : boxes.get(index);
    if (!item) {
      continue;
    }
    const dx =
      alignment === 'left'
        ? target.left - item.left
        : alignment === 'center-x'
          ? target.centerX - item.centerX
          : alignment === 'right'
            ? target.left + target.width - item.left - item.width
            : 0;
    const dy =
      alignment === 'top'
        ? target.top - item.top
        : alignment === 'center-y'
          ? target.centerY - item.centerY
          : alignment === 'bottom'
            ? target.top + target.height - item.top - item.height
            : 0;
    result.set(index, {
      ...member,
      x: adjustedOffset(member.x, dx * Percent, 10_000),
      y: adjustedOffset(member.y, dy * Percent, 10_000),
    });
  }
  return result;
}

export function marqueeBox(a: Point, b: Point) {
  return toBox(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

export function intersects(a: LayerBox, b: LayerBox) {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

// Only facing edges form a gap. An unrelated row of layers must not attract the selection.
function facingGaps(box: LayerBox, siblings: ReadonlyArray<LayerBox>, axis: GuideAxis) {
  const [start, , end] = getAnchors(box, axis);
  const crossAxis = axis === 'x' ? 'y' : 'x';
  const [near, , far] = getAnchors(box, crossAxis);
  type Gap = { axis: GuideAxis; start: number; end: number; cross: number };
  let before: Gap | undefined;
  let after: Gap | undefined;
  for (const sibling of siblings) {
    const [p, , q] = getAnchors(sibling, crossAxis);
    if (q < near || p > far) {
      continue;
    }
    const cross = (Math.max(near, p) + Math.min(far, q)) / 2;
    const [a, , b] = getAnchors(sibling, axis);
    if (b <= start && (!before || b > before.start)) {
      before = { axis, start: b, end: start, cross };
    }
    if (a >= end && (!after || a < after.end)) {
      after = { axis, start: end, end: a, cross };
    }
  }
  return { before, after };
}

function equalSpacing(box: LayerBox, siblings: ReadonlyArray<LayerBox>, axis: GuideAxis) {
  const { before, after } = facingGaps(box, siblings, axis);
  if (!before || !after) {
    return Infinity;
  }
  return (after.end - after.start - (before.end - before.start)) / 2;
}

/** Show both distances at an equal-spacing snap, otherwise just the nearest gap. */
export function measureGaps(box: LayerBox, siblings: ReadonlyArray<LayerBox>) {
  return (['x', 'y'] as const).flatMap((axis) => {
    const { before, after } = facingGaps(box, siblings, axis);
    const gaps = [before, after].filter((g) => g !== undefined).filter((g) => g.end - g.start >= 1 / CanvasPoints);
    const nearest = Math.min(...gaps.map((g) => g.end - g.start));
    return gaps.filter((g) => g.end - g.start - nearest < 0.00001);
  });
}

/** The box around ink outline `points` (fractions of the art frame) once the frame turns `degrees` about its center. */
export function projectInk(points: ReadonlyArray<Point>, frame: LayerBox, degrees: number): LayerBox | undefined {
  const place = Matrix.multiply(
    Matrix.rotated(degToRad(degrees), frame.centerX, frame.centerY),
    Matrix.translated(frame.centerX - frame.width / 2, frame.centerY - frame.height / 2),
    Matrix.scaled(frame.width, frame.height),
  );
  const bounds = coordinateBounds(
    Matrix.mapPoints(
      place,
      points.flatMap((point) => [point.x, point.y]),
    ),
  );
  return bounds ? fromBounds(bounds) : undefined;
}
