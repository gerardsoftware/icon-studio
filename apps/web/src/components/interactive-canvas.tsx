// The OpenPencil scene owns editable layer geometry. The worker supplies material and platform previews.

import type { LayerSpec } from '@icon-studio/core/browser';
import { useKeyHold } from '@tanstack/react-hotkeys';
import {
  Columns3Icon,
  ScalingIcon,
  RotateCwIcon,
  Grid3x3Icon,
  RulerIcon,
  MagnetIcon,
  LoaderIcon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
} from 'lucide-react';
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, PointerEvent, ReactNode } from 'react';

import { ActualSizes, CompareDesigns } from '#components/canvas-previews';
import { PencilCanvas } from '#components/pencil-canvas';
import { canEditPoints, PencilPoints } from '#components/pencil-points';
import { editLayouts, usePencilScene } from '#studio/use-pencil-scene';
import { KeylineOverlay, KeylinePicker } from '#components/keylines';
import type { KeylineSettings } from '#components/keylines';
import { getKeylines } from '#studio/keylines';
import { useCanvasModes } from '#components/motion';
import { GuideLine, Ruler, RulerWidth, SnapLines } from '#components/canvas-guides';
import { CanvasMenu } from '#components/canvas-menu';
import type { CanvasImports } from '#components/canvas-menu';
import { MonoPreview } from '#components/variant-settings';
import { monoCanvasScale, AndroidLayerScale } from '#engine/android-preview';
import { transparentVariant } from '#engine/assignments';
import { editMono } from '#studio/mono';
import type { RecipeCheck } from '#studio/validation';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import { Separator } from '#components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/ui/tooltip';
import type { StudioEngine } from '#engine/studio-engine';
import {
  alignSelection,
  rotateSelection,
  measureGaps,
  intersects,
  marqueeBox,
  DefaultView,
  FullInk,
  CanvasPoints,
  placeGuide,
  NudgeSteps,
  formatTransform,
  getUnionBox,
  transformSelection,
  getLayerBox,
  isPickable,
  layoutChanges,
  moveLayer,
  nudgeLayer,
  scaleLayerFromHandle,
  zoomAround,
} from '#studio/canvas-geometry';
import type {
  CanvasCommand,
  SelectionFrame,
  CanvasItem,
  CanvasView,
  InkBounds,
  LayerBox,
  LayerTransform,
  Point,
  SnapGuide,
  SnapMark,
} from '#studio/canvas-geometry';
import { useCanvasPreview } from '#studio/hooks';
import { useStudioHotkeys } from '#studio/hotkeys';
import { cn } from '#lib/utils';
import type { PreviewView } from '#studio/hooks';
import { resolveSource } from '#studio/layer-art';
import type { ImageCache } from '#studio/layer-art';
import type { LayerRange } from '#studio/groups';
import { contains, matchingGroup, rangeIndices, selectionRange, toggleSelection, groupsAt } from '#studio/groups';
import { isLocked, studioReducer, getDesignConfig } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

export type Backdrop = 'dots' | 'checkered' | 'wallpaper';

/** The artboard's size at 100% zoom: 448px, or less in a small viewport. */
const ArtboardSize = 448;
const ArtboardFill = 0.76;
const ToolbarClearance = 80;
const MaxPreviewPixelRatio = 2;
const ZoomStep = 1.25;
const useIsomorphicLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect;
const WheelZoomRate = 0.0015;
const HandleCorners = ['nw', 'ne', 'sw', 'se'] as const;
const NoLayers: ReadonlyArray<LayerSpec> = [];
const ArrowDirections = new Map<string, Point>([
  ['ArrowLeft', { x: -1, y: 0 }],
  ['ArrowRight', { x: 1, y: 0 }],
  ['ArrowUp', { x: 0, y: -1 }],
  ['ArrowDown', { x: 0, y: 1 }],
]);

type HandleCorner = (typeof HandleCorners)[number];

/** A pointer gesture in progress. Move and scale edit a draft that is dispatched only on release. */
type Gesture =
  | {
      readonly kind: 'guide';
      readonly pointerId: number;
      readonly index: number;
      readonly axis: SnapGuide['axis'];
      readonly origin: number;
      readonly artboardSize: number;
      readonly offset: number;
    }
  | {
      readonly kind: 'marquee';
      readonly startPointer: Point;
      readonly pointerId: number;
      readonly additive: boolean;
    }
  | {
      readonly kind: 'move';
      readonly duplicate?: LayerRange;
      readonly toggle?: LayerRange;
      readonly artboardSize: number;
      readonly pointerId: number;
      readonly index: number;
      readonly start: LayerTransform;
      readonly frame?: SelectionFrame;
      readonly startBox: LayerBox;
      readonly startPointer: Point;
      readonly siblings: ReadonlyArray<LayerBox>;
    }
  | {
      readonly kind: 'scale' | 'rotate';
      readonly siblings: ReadonlyArray<LayerBox>;
      readonly artboardSize: number;
      readonly startBox: LayerBox;
      readonly pointerId: number;
      readonly index: number;
      readonly start: LayerTransform;
      readonly frame?: SelectionFrame;
      readonly ink: InkBounds;
      readonly center: Point;
      readonly startPointer: Point;
    }
  | { readonly kind: 'pan'; readonly pointerId: number; readonly startView: CanvasView; readonly startPointer: Point };

const IdentityTransform = { x: 0, y: 0, scale: 100 };

interface Draft {
  readonly siblings: ReadonlyArray<LayerBox>;
  readonly layouts: ReadonlyMap<number, LayerTransform>;
  readonly transform: LayerTransform;
  readonly mode: 'move' | 'scale' | 'rotate';
  readonly duplicate?: LayerRange;
}

export interface MonoCanvas {
  readonly state: StudioState;
  readonly check: RecipeCheck | null;
}

export function InteractiveCanvas(
  props: CanvasImports & {
    readonly images: ImageCache;
    readonly imageVersion: number;
    readonly mono?: MonoCanvas;
    readonly project: MonoCanvas;
    readonly canvasCommand: React.RefObject<Dispatch<CanvasCommand> | null>;
    readonly onEditLayer: () => void;
    readonly state: StudioState;
    readonly dispatch: Dispatch<StudioAction>;
    readonly engine: StudioEngine;
    readonly view: PreviewView;
    readonly backdrop: Backdrop;
    readonly children: ReactNode;
    /** Whether the canvas shortcuts are live: the Design tab is showing and no dialog is open. */
    readonly hasHotkeys: boolean;
    /** Reports whether a move or scale is in progress, so the app can hold shortcuts that edit layers. */
    readonly onGestureChange: (isActive: boolean) => void;
  },
) {
  const { onGestureChange } = props;
  const { state, dispatch, view, mono } = props;
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const artboardRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const { images, imageVersion } = props;
  const [short, setShort] = useState(false);
  const [baseSize, setBaseSize] = useState(ArtboardSize);
  const [canvasView, setCanvasView] = useState<CanvasView>(DefaultView);
  const [pixelRatio, setPixelRatio] = useState<number | null>(null);
  const [marquee, setMarquee] = useState<LayerBox>();
  const { comparing, showSizes, switchMode, stopMotion } = useCanvasModes(viewportRef);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [guides, setGuides] = useState<ReadonlyArray<SnapMark>>([]);
  const [snapping, setSnapping] = useState(true);
  const [showRulers, setShowRulers] = useState(!!state.guides?.length);
  const [extent, setExtent] = useState({ width: 0, height: 0 });
  const [movingGuide, setMovingGuide] = useState<{ guide: SnapGuide; index: number; remove: boolean }>();
  const visibleGuides = showRulers ? (state.guides ?? []) : [];
  const [editingPath, setEditingPath] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  // Space held turns a left drag into a pan, as in design tools; while typing, Space stays a space.
  const isSpaceDown = useKeyHold('Space') && props.hasHotkeys && !isTyping();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [showKeylines, setShowKeylines] = useState(false);

  const sizesOnly = showSizes && short;
  const standalone = mono?.state.config.androidThemed === 'asset';
  const layers = standalone ? NoLayers : (state.config.recipe.layers ?? NoLayers);
  const { scene, items, transforms } = usePencilScene(props.project.state, images, imageVersion, standalone);
  const [pathPreview, setPathPreview] = useState<StudioState['config']['recipe']>();
  const pointIndex =
    scene &&
    editingPath !== null &&
    editingPath === state.selected &&
    !state.range &&
    !mono &&
    !comparing &&
    !sizesOnly &&
    !isLocked(state, editingPath) &&
    canEditPoints(state, editingPath)
      ? editingPath
      : null;
  if (editingPath !== null && pointIndex === null) {
    setEditingPath(null);
  }
  const frameScale = mono && !standalone ? monoCanvasScale(mono.state.config) : 1;
  const [settings, setSettings] = useState<KeylineSettings>({ preset: 'Basic', horizontal: 0, vertical: 0 });
  const androidFrame = mono ? AndroidLayerScale / frameScale : 1;
  const keylines = useMemo(
    () => getKeylines(settings.preset, settings.horizontal, settings.vertical, androidFrame),
    [settings, androidFrame],
  );
  const requestedSize = sizesOnly ? 128 : baseSize * canvasView.zoom;
  const project = mono?.state;
  const original = props.project.state;
  // Allocate duplicate identities and remap groups once per gesture. Only the graph's layouts change on moves.
  const duplicate = draft?.duplicate;
  const copy = useMemo(() => {
    if (!duplicate) {
      return;
    }
    const next = studioReducer(original, { type: 'duplicate-drag', range: duplicate, layouts: new Map() });
    if (next === original || next.selected === null) {
      return;
    }
    return { state: next, start: next.selected, indices: rangeIndices(duplicate) };
  }, [original, duplicate]);
  const previewConfig = useMemo(() => {
    if (draft && copy) {
      const { start, indices } = copy;
      let current = copy.state;
      if (project) {
        for (const [offset, index] of indices.entries()) {
          const layout = draft.layouts.get(index);
          if (layout) {
            current = editMono(current, { type: 'update-layout', index: start + offset, layout }) ?? current;
          }
        }
        return current.config;
      }
      const config = getDesignConfig(current.config, current.design);
      const layers = config.recipe.layers?.map((layer, index) => {
        const source = indices[index - start];
        const layout = source === undefined ? undefined : draft.layouts.get(source);
        return layout && layer.type !== 'group' ? { ...layer, layout } : layer;
      });
      return { ...config, recipe: { ...config.recipe, layers } };
    }
    if (pointIndex !== null && pathPreview) {
      return { ...state.config, recipe: pathPreview };
    }
    if (!draft || duplicate) {
      return project?.config ?? state.config;
    }
    if (project) {
      let current = project;
      for (const [index, layout] of draft.layouts) {
        current = editMono(current, { type: 'update-layout', index, layout }) ?? current;
      }
      return current.config;
    }
    return scene ? { ...state.config, recipe: scene.project(state.config.recipe) } : state.config;
  }, [state.config, scene, draft, project, copy, duplicate, pointIndex, pathPreview]);
  const transparent = !mono && (view.enclosure === 'transparent' || transparentVariant(previewConfig));
  const preview = useCanvasPreview(
    props.engine,
    previewConfig,
    state.files,
    view,
    mono || pixelRatio === null ? null : Math.ceil((comparing ? baseSize : requestedSize) * pixelRatio),
    draft ? requestedSize : undefined,
  );
  // A draft keeps its artboard dimensions until the full-resolution frame arrives.
  const displaySize = mono
    ? requestedSize
    : Math.min(requestedSize, (preview.displayPixels ?? Infinity) / (pixelRatio ?? 1));

  // Fit the artboard to the viewport, and track the display's pixel ratio.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) {
        return;
      }
      const { width, height } = entry.contentRect;
      // Reserve room below the centered icon for the Mono caption and floating controls.
      const availableHeight = Math.max(height - 2 * ToolbarClearance, height / 2);
      const extent = Math.min(width, height);
      setExtent({ width, height });
      setShort(height < 540);
      setBaseSize(Math.max(1, Math.min(ArtboardSize, extent * ArtboardFill, availableHeight)));
      setPixelRatio(Math.min(window.devicePixelRatio, MaxPreviewPixelRatio));
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useEffect(() => onGestureChange(isEditing), [onGestureChange, isEditing]);
  useEffect(() => () => onGestureChange(false), [onGestureChange]);

  // An edit from elsewhere (an undo, the layer list) during a move or scale would leave its draft on a stale layer.
  useEffect(() => {
    if (gestureRef.current && gestureRef.current.kind !== 'pan') {
      setMovingGuide(undefined);
      setMarquee(undefined);
      gestureRef.current = null;
      setDraft(null);
      setGuides([]);
      setIsEditing(false);
    }
  }, [layers]);

  useIsomorphicLayoutEffect(() => {
    for (const layer of layers) {
      for (const child of layer.type === 'group' ? (layer.layers ?? []) : [layer]) {
        const source = child.src === undefined ? undefined : resolveSource(state.files, child.src);
        if (source) {
          images.get(source);
        }
      }
    }
  }, [images, layers, state.files]);

  // Ctrl/Cmd + wheel zooms around the pointer; a plain wheel pans. React's wheel listener is passive.
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      stopMotion();
      if (
        sizesOnly ||
        (comparing && !event.ctrlKey && !event.metaKey) ||
        insideControl(event.target, '[aria-label="Actual Sizes"]')
      ) {
        return;
      }
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const anchor = getViewportOffset(viewport, event.clientX, event.clientY);
        setCanvasView((current) => zoomAround(current, current.zoom * Math.exp(-event.deltaY * WheelZoomRate), anchor));
        return;
      }
      setCanvasView((current) => ({
        ...current,
        panX: current.panX - event.deltaX,
        panY: current.panY - event.deltaY,
      }));
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, [sizesOnly, comparing, stopMotion]);

  function toArtboard(clientX: number, clientY: number): Point {
    const rect = artboardRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) {
      return { x: 0, y: 0 };
    }
    return { x: (clientX - rect.left) / rect.width, y: (clientY - rect.top) / rect.height };
  }

  function findImageLayer(index: number) {
    const layer = layers[index];
    return layer && layer.type !== 'group' ? layer : undefined;
  }

  function cancelGesture() {
    scene?.cancelLayouts();
    gestureRef.current = null;
    setDraft(null);
    setGuides([]);
    setMovingGuide(undefined);
    setMarquee(undefined);
    setIsPanning(false);
    setIsEditing(false);
  }

  const range = state.range;
  const bounds =
    range &&
    getUnionBox(items.filter((item) => contains(range, item.index) && isPickable(item)).map((item) => item.box));
  const selectedItem: CanvasItem | undefined =
    range && bounds
      ? {
          name: matchingGroup(state.config, range)?.name ?? `${range.count} Layers`,
          box: bounds,
          index: range.start,
          visible: true,
          hasInk: true,
          isGroup: false,
        }
      : items.find((item) => item.index === state.selected && isPickable(item));

  const selectionLocked = range
    ? rangeIndices(range).some((i) => isLocked(state, i))
    : state.selected !== null && isLocked(state, state.selected);
  function selectionFrame(index: number, selection = range): SelectionFrame | undefined {
    if (!selection || !contains(selection, index)) {
      return;
    }
    const members = new Map<number, LayerTransform>();
    // Sidebar commands can target an entirely hidden selection. Keep its handles off the canvas.
    const selected = items.filter((item) => contains(selection, item.index));
    const visible = selected.filter(isPickable);
    const box = getUnionBox((visible.length ? visible : selected).map((item) => item.box));
    if (!box) {
      return;
    }
    for (const i of rangeIndices(selection)) {
      const transform = transforms.get(`layers.${i}`);
      if (transform) {
        members.set(i, transform);
      }
    }
    // Keep the same pivot while scrubbing an asymmetric layer through successive angles.
    const layer = selection.count === 1 ? findImageLayer(index) : undefined;
    const start = members.get(index);
    if (layer && start?.rotation) {
      const source = layer.src && resolveSource(state.files, layer.src);
      const ink = source && images.getInk(source);
      const pivot = getLayerBox(start, source ? images.measure(source) : null, ink && ink !== 'empty' ? ink : FullInk);
      return { box, members, pivot: { x: pivot.centerX, y: pivot.centerY } };
    }
    return { box, members };
  }

  useImperativeHandle(props.canvasCommand, () => (command: CanvasCommand) => {
    const index = range?.start ?? state.selected;
    if (index === null || selectionLocked) {
      return;
    }
    const frame = selectionFrame(index, range ?? { start: index, count: 1 });
    if (!frame) {
      return;
    }
    if (command.type === 'rotate-selection' && command.absolute) {
      const start = frame.members.get(index);
      if (!start) {
        return;
      }
      const rotated = stageLayouts(rotateSelection(frame, command.degrees - (start.rotation ?? 0))).get(index);
      if (rotated) {
        dispatch({ type: 'update-layout', index, layout: layoutChanges(start, rotated) });
      }
      return;
    }
    const boxes = new Map(items.map((item) => [item.index, item.box]));
    commitFrame(
      frame,
      stageLayouts(alignSelection(frame, boxes, command, !!range && !!matchingGroup(state.config, range))),
    );
  });

  function select(selection?: LayerRange) {
    if (selection && selection.count > 1) {
      dispatch({ type: 'select-range', range: selection });
    } else {
      dispatch({ type: 'select-layer', index: selection?.start ?? null });
    }
  }

  function completeMarquee(gesture: Extract<Gesture, { kind: 'marquee' }>) {
    const indices = marquee
      ? items
          .filter(
            (item) =>
              isPickable(item) && !isLocked(state, item.index) && !item.isGroup && intersects(marquee, item.box),
          )
          .map((item) => item.index)
      : [];
    if (gesture.additive) {
      if (range) {
        indices.push(...rangeIndices(range));
      } else if (state.selected !== null) {
        indices.push(state.selected);
      }
    }
    select(selectionRange(indices));
  }

  function pick(clientX: number, clientY: number) {
    const index = scene?.pick(toArtboard(clientX, clientY));
    return items.find((item) => item.index === index);
  }

  function stageLayouts(layouts: ReadonlyMap<number, LayerTransform>) {
    return scene ? editLayouts(scene, layouts) : new Map<number, LayerTransform>();
  }

  function updateDraft(gesture: Exclude<Gesture, { kind: 'pan' | 'marquee' | 'guide' }>, transform: LayerTransform) {
    const layouts = gesture.frame
      ? transformSelection(gesture.frame, transform)
      : new Map([[gesture.index, transform]]);
    setDraft({
      layouts: stageLayouts(layouts),
      transform,
      mode: gesture.kind,
      siblings: gesture.siblings,
      duplicate: gesture.kind === 'move' ? gesture.duplicate : undefined,
    });
  }

  function commitFrame(frame: SelectionFrame, layouts: ReadonlyMap<number, LayerTransform>, duplicate?: LayerRange) {
    const changes = new Map<number, Partial<LayerTransform>>();
    for (const [index, start] of frame.members) {
      const layout = layoutChanges(start, layouts.get(index) ?? start);
      if (Object.keys(layout).length) {
        changes.set(index, layout);
      }
    }
    if (changes.size) {
      dispatch(
        duplicate
          ? { type: 'duplicate-drag', range: duplicate, layouts: changes }
          : { type: 'transform-range', layouts: changes },
      );
    }
  }

  function snapOptions(size: number) {
    return { size, keylines: showKeylines ? keylines : undefined, rulers: visibleGuides };
  }

  function dragGuide(gesture: Extract<Gesture, { kind: 'guide' }>, event: PointerEvent<HTMLDivElement>) {
    const { axis, origin, artboardSize, offset, index } = gesture;
    const rect = event.currentTarget.getBoundingClientRect();
    const coordinate = axis === 'x' ? event.clientX : event.clientY;
    const remove =
      coordinate < (axis === 'x' ? rect.left : rect.top) + RulerWidth ||
      coordinate > (axis === 'x' ? rect.right : rect.bottom);
    const position = (coordinate - origin - offset) / artboardSize;
    const free = !snapping || event.ctrlKey || event.metaKey || event.altKey;
    const guide = placeGuide(
      axis,
      position,
      items.filter(isPickable).map((item) => item.box),
      free ? undefined : snapOptions(artboardSize),
    );
    return { guide, index, remove };
  }

  function commitGuide({ guide, index, remove }: NonNullable<typeof movingGuide>) {
    const existing = visibleGuides[index];
    if (existing ? !remove && existing.position === guide.position : remove) {
      return;
    }
    const next = visibleGuides.filter((_, i) => i !== index);
    if (!remove && !next.some((g) => g.axis === guide.axis && g.position === guide.position)) {
      next.splice(index, 0, guide);
    }
    dispatch({ type: 'set-guides', guides: next });
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const viewport = viewportRef.current;
    if (!viewport || gestureRef.current) {
      return;
    }
    stopMotion();
    viewport.focus({ preventScroll: true });
    const startPointer = { x: event.clientX, y: event.clientY };
    if (event.button === 1 || (event.button === 0 && isSpaceDown)) {
      event.preventDefault();
      viewport.setPointerCapture(event.pointerId);
      gestureRef.current = { kind: 'pan', pointerId: event.pointerId, startView: canvasView, startPointer };
      setIsPanning(true);
      return;
    }
    if (sizesOnly || comparing || event.button !== 0) {
      return;
    }
    if (pointIndex !== null) {
      setEditingPath(null);
    }
    const targetElement = insideControl(event.target, '[data-guide-axis]');
    const axis = targetElement && targetElement.getAttribute('data-guide-axis');
    const rect = targetElement && artboardRef.current?.getBoundingClientRect();
    if (targetElement && (axis === 'x' || axis === 'y') && rect && rect.width) {
      const index = Number(targetElement.getAttribute('data-guide-index') ?? visibleGuides.length);
      const origin = axis === 'x' ? rect.left : rect.top;
      const coordinate = axis === 'x' ? event.clientX : event.clientY;
      const existing = visibleGuides[index];
      const offset = existing ? coordinate - origin - existing.position * rect.width : 0;
      viewport.setPointerCapture(event.pointerId);
      gestureRef.current = {
        kind: 'guide',
        axis,
        index,
        pointerId: event.pointerId,
        origin,
        artboardSize: rect.width,
        offset,
      };
      setIsEditing(true);
      return;
    }
    const hit = pick(event.clientX, event.clientY);
    if (!hit) {
      viewport.setPointerCapture(event.pointerId);
      gestureRef.current = {
        kind: 'marquee',
        pointerId: event.pointerId,
        startPointer: toArtboard(event.clientX, event.clientY),
        additive: event.shiftKey,
      };
      setIsEditing(true);
      return;
    }
    const index = hit.index;
    const stack = groupsAt(state.config, index);
    const currentGroup = range && matchingGroup(state.config, range);
    const selected = range ? contains(range, index) : state.selected === index;
    const single = { start: index, count: 1 };
    const clicked = stack[0] ?? single;
    if (event.ctrlKey || event.metaKey) {
      const child = currentGroup ? stack[stack.indexOf(currentGroup) + 1] : undefined;
      select(child ?? single);
      props.onEditLayer();
      return;
    }
    const target = selected ? (range ?? single) : clicked;
    if (!selected && !event.shiftKey) {
      select(target);
    }
    if (rangeIndices(target).some((i) => isLocked(state, i))) {
      return;
    }
    const frame = target.count > 1 ? selectionFrame(index, target) : undefined;
    const layer = findImageLayer(hit.index);
    const start = frame ? IdentityTransform : transforms.get(`layers.${hit.index}`);
    if (hit.isGroup || !layer || !start) {
      props.onEditLayer();
      return;
    }
    viewport.setPointerCapture(event.pointerId);
    gestureRef.current = {
      kind: 'move',
      duplicate: event.altKey ? target : undefined,
      toggle: event.shiftKey ? (selected ? single : clicked) : undefined,
      artboardSize: artboardRef.current?.getBoundingClientRect().width ?? displaySize,
      pointerId: event.pointerId,
      index: hit.index,
      start,
      frame,
      startBox: frame?.box ?? hit.box,
      startPointer,
      siblings: items
        .filter((item) => item.index !== hit.index && !frame?.members.has(item.index) && isPickable(item))
        .map((item) => item.box),
    };
    setIsEditing(true);
  }

  function onHandlePointerDown(
    event: PointerEvent<HTMLDivElement>,
    item: CanvasItem,
    kind: 'scale' | 'rotate' = 'scale',
  ) {
    const viewport = viewportRef.current;
    const rect = artboardRef.current?.getBoundingClientRect();
    const layer = findImageLayer(item.index);
    const frame =
      kind === 'rotate' || layer?.layout?.rotation
        ? selectionFrame(item.index, range ?? { start: item.index, count: 1 })
        : selectionFrame(item.index);
    const start = frame ? IdentityTransform : transforms.get(`layers.${item.index}`);
    if (!viewport || !rect || !layer || !start || event.button !== 0) {
      return;
    }
    // Express the graph's painted bounds in a unit square centered on the original pivot.
    const source = getLayerBox(start, null);
    const ink = frame
      ? FullInk
      : {
          left: (item.box.left - source.left) / source.width,
          top: (item.box.top - source.top) / source.height,
          width: item.box.width / source.width,
          height: item.box.height / source.height,
        };
    event.stopPropagation();
    stopMotion();
    viewport.focus({ preventScroll: true });
    viewport.setPointerCapture(event.pointerId);
    gestureRef.current = {
      kind,
      siblings: items
        .filter(
          (candidate) =>
            candidate.index !== item.index && !frame?.members.has(candidate.index) && isPickable(candidate),
        )
        .map((candidate) => candidate.box),
      artboardSize: rect.width,
      startBox: item.box,
      pointerId: event.pointerId,
      index: item.index,
      start,
      frame,
      ink,
      center: {
        x: rect.left + (kind === 'rotate' && frame?.pivot ? frame.pivot.x : item.box.centerX) * rect.width,
        y: rect.top + (kind === 'rotate' && frame?.pivot ? frame.pivot.y : item.box.centerY) * rect.height,
      },
      startPointer: { x: event.clientX, y: event.clientY },
    };
    setIsEditing(true);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture) {
      if (comparing || sizesOnly) {
        return;
      }
      setHovered(pick(event.clientX, event.clientY)?.index ?? null);
      return;
    }
    if (gesture.pointerId !== event.pointerId) {
      return;
    }
    const pointer = { x: event.clientX, y: event.clientY };
    switch (gesture.kind) {
      case 'guide': {
        setMovingGuide(dragGuide(gesture, event));
        return;
      }
      case 'pan': {
        setCanvasView({
          ...gesture.startView,
          panX: gesture.startView.panX + pointer.x - gesture.startPointer.x,
          panY: gesture.startView.panY + pointer.y - gesture.startPointer.y,
        });
        return;
      }
      case 'marquee': {
        const end = toArtboard(pointer.x, pointer.y);
        setMarquee(marqueeBox(gesture.startPointer, end));
        return;
      }
      case 'rotate': {
        if (!gesture.frame) {
          return;
        }
        const angle = (p: Point) => Math.atan2(p.y - gesture.center.y, p.x - gesture.center.x);
        const delta = ((angle(pointer) - angle(gesture.startPointer)) * 180) / Math.PI;
        const step = event.shiftKey ? 15 : 1;
        const rotation = Math.round((((delta + 540) % 360) - 180) / step) * step;
        setDraft({
          layouts: stageLayouts(rotateSelection(gesture.frame, rotation)),
          mode: 'rotate',
          siblings: gesture.siblings,
          transform: { ...IdentityTransform, rotation },
        });
        return;
      }
      case 'move': {
        if (!draft && Math.hypot(pointer.x - gesture.startPointer.x, pointer.y - gesture.startPointer.y) < 3) {
          return;
        }
        if (gesture.toggle && !draft) {
          select(
            gesture.duplicate ??
              (gesture.frame ? selectionRange([...gesture.frame.members.keys()]) : { start: gesture.index, count: 1 }),
          );
        }
        const delta = {
          x: (pointer.x - gesture.startPointer.x) / gesture.artboardSize,
          y: (pointer.y - gesture.startPointer.y) / gesture.artboardSize,
        };
        const result = moveLayer(gesture.start, gesture.startBox, delta, gesture.siblings, {
          bypassSnap: !snapping || event.ctrlKey || event.metaKey || (event.altKey && !gesture.duplicate),
          snap: snapOptions(gesture.artboardSize),
          lockAxis: event.shiftKey,
        });
        updateDraft(gesture, result.transform);
        setGuides(result.guides);
        return;
      }
      case 'scale': {
        const result = scaleLayerFromHandle(
          gesture.start,
          null,
          gesture.ink,
          gesture.center,
          gesture.startPointer,
          pointer,
          snapping && !event.altKey && !event.ctrlKey && !event.metaKey
            ? { ...snapOptions(gesture.artboardSize), box: gesture.startBox, siblings: gesture.siblings }
            : undefined,
        );
        setGuides(result.guides);
        updateDraft(gesture, result.transform);
        return;
      }
    }
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    if (gesture.kind === 'guide') {
      if (movingGuide) {
        commitGuide(dragGuide(gesture, event));
      }
    } else if (gesture.kind === 'marquee') {
      completeMarquee(gesture);
    } else if (draft && gesture.kind !== 'pan') {
      const frame = gesture.frame ?? { box: gesture.startBox, members: new Map([[gesture.index, gesture.start]]) };
      commitFrame(frame, draft.layouts, draft.duplicate);
    } else if (gesture.kind === 'move') {
      if (gesture.toggle) {
        select(toggleSelection(state.selected, range, gesture.toggle));
      }
      props.onEditLayer();
    }
    cancelGesture();
  }

  function nudge(event: KeyboardEvent, step: number) {
    const direction = ArrowDirections.get(event.key);
    const index = state.selected;
    const start = index === null ? undefined : transforms.get(`layers.${index}`);
    if (
      selectionLocked ||
      !direction ||
      index === null ||
      !start ||
      !selectedItem ||
      selectedItem.isGroup ||
      gestureRef.current
    ) {
      return;
    }
    const frame = selectionFrame(index);
    if (frame) {
      commitFrame(frame, stageLayouts(transformSelection(frame, nudgeLayer(IdentityTransform, direction, step))));
      return;
    }
    const next = stageLayouts(new Map([[index, nudgeLayer(start, direction, step)]]));
    const layout = layoutChanges(start, next.get(index) ?? start);
    if (Object.keys(layout).length) {
      dispatch({ type: 'update-layout', index, layout });
    }
  }

  useStudioHotkeys(
    {
      zoomIn: () => zoomBy(ZoomStep),
      zoomOut: () => zoomBy(1 / ZoomStep),
      resetView: () => setCanvasView(DefaultView),
      toggleKeylines: () => setShowKeylines((shown) => !shown),
      toggleRulers: () => {
        if (!gestureRef.current && !comparing && !sizesOnly) {
          setShowRulers((shown) => !shown);
        }
      },
      // Held state comes from `useKeyHold`; binding Space only stops it from scrolling or typing elsewhere.
      pan: () => {},
      nudge: (event) => nudge(event, NudgeSteps.normal),
      nudgeCoarse: (event) => nudge(event, NudgeSteps.coarse),
      nudgeFine: (event) => nudge(event, NudgeSteps.fine),
      cancel: () => {
        if (pointIndex !== null) {
          setEditingPath(null);
          return;
        }
        if (gestureRef.current) {
          cancelGesture();
          return;
        }
        if (comparing || showSizes) {
          switchMode('edit');
          if (comparing) {
            setCanvasView(DefaultView);
          }
          return;
        }
        dispatch({ type: 'select-layer', index: null });
      },
    },
    props.hasHotkeys && !isMenuOpen,
  );

  function zoomBy(factor: number) {
    setCanvasView((current) => zoomAround(current, current.zoom * factor, { x: 0, y: 0 }));
  }

  const hoveredItem =
    hovered === state.selected || (range && hovered !== null && contains(range, hovered))
      ? undefined
      : items.find((item) => item.index === hovered && isPickable(item));
  const hoverRange = state.hoveredRange;
  const sidebarBounds =
    hoverRange &&
    getUnionBox(items.filter((item) => contains(hoverRange, item.index) && isPickable(item)).map((item) => item.box));
  const cursor = isPanning
    ? 'grabbing'
    : isSpaceDown
      ? 'grab'
      : hoveredItem && !hoveredItem.isGroup
        ? 'move'
        : 'default';

  const rulers = showRulers && !comparing && !sizesOnly;
  const artworkSize = showSizes ? Math.min(displaySize, Math.max(128, baseSize - 135) * canvasView.zoom) : displaySize;
  const rulerSize = Math.min(artworkSize, extent.width * ArtboardFill * canvasView.zoom) * frameScale;
  const offsetY = canvasView.panY - (showSizes ? 88 : 0);
  const canvas = (
    <div
      ref={viewportRef}
      data-rulers={rulers}
      onContextMenuCapture={(event) => {
        if (comparing || sizesOnly) {
          event.stopPropagation();
          event.preventDefault();
          return;
        }
        // Keyboard invocation acts on the selection. Pointer invocation targets the artwork under the cursor.
        if (event.button === 2 || event.ctrlKey) {
          const hit = pick(event.clientX, event.clientY);
          if (!hit || !range || !contains(range, hit.index)) {
            dispatch({ type: 'select-layer', index: hit?.index ?? null });
          }
        }
      }}
      role="application"
      aria-haspopup="menu"
      aria-label="Icon canvas. Arrow keys move the selected layer; Escape deselects; 0 resets the view; ? lists every shortcut."
      tabIndex={0}
      onDoubleClick={(event) => {
        if (comparing || sizesOnly || insideControl(event.target, 'button')) {
          return;
        }
        const hit = pick(event.clientX, event.clientY);
        if (hit && !range && !mono && !isLocked(state, hit.index) && canEditPoints(state, hit.index)) {
          setEditingPath(hit.index);
          return;
        }
        if (!hit || !range) {
          return;
        }
        const stack = groupsAt(state.config, hit.index);
        const group = matchingGroup(state.config, range);
        select((group ? stack[stack.indexOf(group) + 1] : undefined) ?? { start: hit.index, count: 1 });
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelGesture}
      onPointerLeave={() => setHovered(null)}
      onAuxClick={(event) => event.preventDefault()}
      className={cn(viewport, Backdrops[props.backdrop])}
      style={{ cursor }}
    >
      <div
        data-artwork=""
        hidden={comparing || sizesOnly}
        className={cn('absolute top-1/2 left-1/2', transparent && 'outline outline-foreground/35')}
        style={{
          width: artworkSize,
          maxWidth: `${ArtboardFill * canvasView.zoom * 100}%`,
          aspectRatio: '1',
          transform: `translate(calc(-50% + ${canvasView.panX}px), calc(-50% + ${offsetY}px))`,
        }}
      >
        {mono ? (
          <MonoPreview
            engine={props.engine}
            check={mono.check}
            config={previewConfig}
            backingSize={requestedSize * (draft ? Math.min(1, pixelRatio ?? 1) : (pixelRatio ?? 1))}
          />
        ) : (
          <PencilCanvas result={preview.result} className={artboardLayer} />
        )}
        <KeylineOverlay scale={frameScale} visible={showKeylines} lines={keylines} />
        {/* The centered recipe frame accounts for Android's safe zone and launcher crop.
            Pointer coordinates, drag distances and handles all use its measured bounds. */}
        <div
          ref={artboardRef}
          className="absolute top-1/2 left-1/2 aspect-square -translate-1/2"
          style={{ width: `${frameScale * 100}%` }}
        >
          {visibleGuides.map((guide, index) =>
            movingGuide?.index === index ? null : (
              <GuideLine
                key={guide.axis + guide.position}
                index={index}
                guide={guide}
                active={guides.some((mark) => mark.axis === guide.axis && mark.position === guide.position)}
                dragging={false}
              />
            ),
          )}
          {movingGuide && !movingGuide.remove && (
            <GuideLine guide={movingGuide.guide} index={movingGuide.index} dragging active />
          )}
          {pointIndex !== null && scene ? (
            <PencilPoints
              scene={scene}
              onPreview={setPathPreview}
              index={pointIndex}
              state={state}
              dispatch={dispatch}
              onClose={() => setEditingPath(null)}
            />
          ) : (
            <>
              <svg
                aria-hidden="true"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className={cn(artboardLayer, 'pointer-events-none overflow-visible')}
              >
                {sidebarBounds && <BoxOutline box={sidebarBounds} isDashed={false} />}
                {marquee && (
                  <rect
                    x={marquee.left * 100}
                    y={marquee.top * 100}
                    width={marquee.width * 100}
                    height={marquee.height * 100}
                    className="fill-brand/10 stroke-brand"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                {(marquee || (range && !matchingGroup(state.config, range))) &&
                  items
                    .filter(
                      (item) =>
                        isPickable(item) &&
                        !isLocked(state, item.index) &&
                        (marquee ? intersects(marquee, item.box) : range && contains(range, item.index)),
                    )
                    .map((item) => <BoxOutline key={item.index} box={item.box} isDashed />)}
                {hoveredItem && <BoxOutline box={hoveredItem.box} isDashed={hoveredItem.isGroup} />}
                {selectedItem && <BoxOutline box={selectedItem.box} isDashed={selectedItem.isGroup} />}
                {selectedItem && guides.length > 0 && draft && (
                  <SnapLines marks={guides} box={selectedItem.box} siblings={draft.siblings} />
                )}
              </svg>
              {hoveredItem && draft === null && !isPanning && <NameTag item={hoveredItem} />}
              {selectedItem && <NameTag item={selectedItem} isSelected />}
              {selectedItem && !selectionLocked && !selectedItem.isGroup && (
                <div
                  aria-label="Rotate Selection"
                  title="Drag to rotate · Shift snaps to 15°"
                  onPointerDown={(event) => onHandlePointerDown(event, selectedItem, 'rotate')}
                  style={{
                    left: `${selectedItem.box.centerX * 100}%`,
                    top: `calc(${(selectedItem.box.top + selectedItem.box.height) * 100}% + 20px)`,
                  }}
                  className="absolute grid size-5 -translate-1/2 cursor-grab place-items-center rounded-full border border-brand bg-background text-link shadow-xs active:cursor-grabbing"
                >
                  <RotateCwIcon className="size-3" />
                </div>
              )}
              {draft?.mode === 'move' && selectedItem && <GapLabels box={selectedItem.box} siblings={draft.siblings} />}
              {selectedItem &&
                !selectionLocked &&
                !selectedItem.isGroup &&
                HandleCorners.map((corner) => (
                  <div
                    key={corner}
                    data-corner={corner}
                    onPointerDown={(event) => onHandlePointerDown(event, selectedItem)}
                    className={cn(handle, HandleCursors[corner])}
                    style={getHandlePosition(selectedItem.box, corner)}
                  />
                ))}
            </>
          )}
        </div>
      </div>

      {rulerSize > 0 && (
        <div className="canvas-rulers" inert={!rulers}>
          <Ruler size={rulerSize} axis="x" offset={canvasView.panX} extent={extent.width} />
          <Ruler size={rulerSize} axis="y" offset={offsetY} extent={extent.height} />
          <div className="absolute top-0 left-0 z-10 size-5 border-r border-b bg-background" />
        </div>
      )}
      {movingGuide && (
        <Badge className={cn(pill, statusPosition)}>
          {movingGuide.remove
            ? 'Remove Guide'
            : (movingGuide.guide.axis === 'x' ? 'X ' : 'Y ') +
              Math.round(movingGuide.guide.position * CanvasPoints) +
              ' px'}
        </Badge>
      )}
      {!showSizes &&
        !comparing &&
        !mono &&
        !layers.length &&
        !movingGuide &&
        !visibleGuides.length &&
        !showKeylines && (
          <div className="pointer-events-none absolute left-1/2 top-1/2 w-max max-w-[90%] -translate-1/2 rounded-xl border bg-background/95 px-4 py-3 text-center shadow-sm">
            <p className="text-sm font-semibold">Drop Artwork Here</p>
            <p className="mt-1 text-xs text-muted-foreground">Paste an image or SVG, or add a shape.</p>
          </div>
        )}
      {comparing && (
        <CompareDesigns
          project={props.project}
          engine={props.engine}
          canvasView={canvasView}
          dispatch={dispatch}
          onClose={() => {
            switchMode('edit');
            setCanvasView(DefaultView);
          }}
        />
      )}
      {!comparing && (showSizes || (showKeylines && settings.preset === 'Favicon')) && (
        <ActualSizes
          favicon={!showSizes}
          rulers={rulers}
          standalone={sizesOnly}
          result={preview.result}
          mono={mono && { state: { ...mono.state, config: previewConfig }, check: mono.check }}
        />
      )}
      {draft && (
        <Badge variant="outline" className={cn(pill, statusPosition)}>
          <span className={numericText}>{formatTransform(draft.transform, draft.mode)}</span>
        </Badge>
      )}

      {!comparing && !mono && !draft && !movingGuide && (
        <StatusPill isCurrent={preview.isCurrent} error={preview.error} />
      )}

      <div
        onContextMenuCapture={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 @max-[375px]/stage:gap-0.5 @max-[340px]/stage:gap-0 @max-[375px]/stage:[&>button]:px-0 @max-[375px]/stage:[&>button]:w-6 rounded-lg border bg-background/95 p-1 shadow-sm backdrop-blur-xs"
      >
        {!sizesOnly && (
          <>
            <ZoomButton label="Zoom Out" onClick={() => zoomBy(1 / ZoomStep)}>
              <MinusIcon aria-hidden="true" />
            </ZoomButton>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label="Zoom Level. Double-click to reset."
                    onDoubleClick={() => setCanvasView(DefaultView)}
                    className={cn(
                      numericText,
                      'min-w-14 text-xs text-muted-foreground @max-[375px]/stage:min-w-8 @max-[375px]/stage:px-0',
                    )}
                  />
                }
              >
                {Math.round(canvasView.zoom * 100)}%
              </TooltipTrigger>
              <TooltipContent>Double-click to reset</TooltipContent>
            </Tooltip>
            <ZoomButton label="Zoom In" onClick={() => zoomBy(ZoomStep)}>
              <PlusIcon aria-hidden="true" />
            </ZoomButton>
            <Separator orientation="vertical" className="mx-0.5 h-4 self-center" />
            <ZoomButton label="Fit to View" onClick={() => setCanvasView(DefaultView)}>
              <MaximizeIcon aria-hidden="true" />
            </ZoomButton>
            {!comparing && (
              <>
                <div className="flex items-center">
                  <ZoomButton
                    label="Keylines"
                    hint={settings.preset + ' Keylines (G)'}
                    isActive={showKeylines}
                    onClick={() => setShowKeylines((shown) => !shown)}
                  >
                    <Grid3x3Icon aria-hidden="true" />
                  </ZoomButton>
                  <KeylinePicker
                    visible={showKeylines}
                    settings={settings}
                    onChange={(next) => {
                      setSettings(next);
                      setShowKeylines(true);
                    }}
                    rulers={showRulers}
                    onToggleRulers={() => setShowRulers((shown) => !shown)}
                  />
                </div>
                <ZoomButton
                  label="Rulers and Guides"
                  hint={
                    showRulers
                      ? 'Drag from either ruler to add a guide · Shift+R to hide'
                      : 'Rulers and Guides (Shift+R)'
                  }
                  isActive={showRulers}
                  onClick={() => setShowRulers((shown) => !shown)}
                >
                  <RulerIcon aria-hidden="true" />
                </ZoomButton>
                <ZoomButton
                  label="Snapping"
                  hint={
                    snapping
                      ? 'Snapping On · Press Ctrl or ⌘ after starting a drag to bypass'
                      : 'Snapping Off · Click to enable'
                  }
                  isActive={snapping}
                  onClick={() => setSnapping((enabled) => !enabled)}
                >
                  <MagnetIcon aria-hidden="true" />
                </ZoomButton>
              </>
            )}
          </>
        )}
        <ZoomButton
          label="Compare Variants"
          isActive={comparing}
          onClick={() => {
            switchMode(comparing ? 'edit' : 'compare');
            setCanvasView(DefaultView);
          }}
        >
          <Columns3Icon aria-hidden="true" />
        </ZoomButton>
        <ZoomButton
          label="Actual Sizes"
          isActive={showSizes}
          onClick={() => {
            switchMode(showSizes ? 'edit' : 'sizes');
            setCanvasView(DefaultView);
          }}
        >
          <ScalingIcon aria-hidden="true" />
        </ZoomButton>
        {props.children}
      </div>
    </div>
  );

  return (
    <CanvasMenu
      state={state}
      dispatch={dispatch}
      index={selectedItem?.index ?? null}
      standalone={standalone}
      onAddImage={props.onAddImage}
      onPasteImage={props.onPasteImage}
      onEditLayer={props.onEditLayer}
      onOpenChange={(open) => {
        if (open) {
          cancelGesture();
          setHovered(null);
        }
        setIsMenuOpen(open);
      }}
      showKeylines={showKeylines}
      onToggleKeylines={() => setShowKeylines((shown) => !shown)}
      onFit={() => setCanvasView(DefaultView)}
    >
      {canvas}
    </CanvasMenu>
  );
}

function GapLabels({ box, siblings }: { box: LayerBox; siblings: ReadonlyArray<LayerBox> }) {
  return measureGaps(box, siblings).map(({ axis, start, end, cross }) => {
    const horizontal = axis === 'x';
    return (
      <div
        key={axis + start}
        className="pointer-events-none absolute bg-destructive"
        style={{
          left: `${(horizontal ? start : cross) * 100}%`,
          top: `${(horizontal ? cross : start) * 100}%`,
          width: horizontal ? `${(end - start) * 100}%` : 1,
          height: horizontal ? 1 : `${(end - start) * 100}%`,
        }}
      >
        <span className="absolute left-1/2 top-1/2 -translate-1/2 rounded-sm bg-destructive px-1 text-[10px] whitespace-nowrap text-white tabular-nums">
          {Math.round((end - start) * 1024)} px
        </span>
      </div>
    );
  });
}

function StatusPill(props: { readonly isCurrent: boolean; readonly error: string | null }) {
  if (props.error) {
    return (
      <Badge
        variant="destructive"
        role="alert"
        className={cn(pill, statusPosition, 'h-auto min-h-6 whitespace-normal break-words')}
      >
        <span className={cn(statusDot, 'bg-destructive')} />
        {props.error}
      </Badge>
    );
  }
  if (props.isCurrent) {
    return null;
  }
  return (
    <Badge variant="outline" aria-live="polite" className={cn(pill, statusPosition, 'render-indicator')}>
      <LoaderIcon aria-hidden="true" className="size-3 motion-safe:animate-spin text-link" />
      Updating preview…
    </Badge>
  );
}

function ZoomButton(props: {
  readonly label: string;
  readonly isActive?: boolean;
  readonly hint?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={props.isActive === true ? 'secondary' : 'ghost'}
            size="icon-sm"
            aria-label={props.label}
            aria-pressed={props.isActive}
            onClick={props.onClick}
            className={
              props.isActive !== true
                ? 'text-muted-foreground hover:text-foreground'
                : 'text-link bg-primary/10 hover:bg-primary/15'
            }
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipContent>{props.hint ?? props.label}</TooltipContent>
    </Tooltip>
  );
}

function BoxOutline(props: { readonly box: LayerBox; readonly isDashed: boolean }) {
  const { box } = props;
  return (
    <rect
      x={box.left * 100}
      y={box.top * 100}
      width={box.width * 100}
      height={box.height * 100}
      vectorEffect="non-scaling-stroke"
      strokeDasharray={props.isDashed ? '4 3' : undefined}
      className="fill-none stroke-brand stroke-[1.5px]"
    />
  );
}

function NameTag(props: { readonly item: CanvasItem; readonly isSelected?: boolean }) {
  const { item } = props;
  return (
    <div
      className={cn(
        nameTag,
        props.isSelected === true ? 'bg-brand text-brand-foreground' : 'bg-background text-link shadow-sm',
      )}
      style={{ left: `${item.box.left * 100}%`, top: `${item.box.top * 100}%` }}
    >
      {item.name}
      {item.isGroup && ' · group, not draggable'}
    </div>
  );
}

function getHandlePosition(box: LayerBox, corner: HandleCorner) {
  const x = corner.endsWith('w') ? box.left : box.left + box.width;
  const y = corner.startsWith('n') ? box.top : box.top + box.height;
  return { left: `${x * 100}%`, top: `${y * 100}%` };
}

function insideControl(target: EventTarget | null, selector: string) {
  return (
    target &&
    'nodeType' in target &&
    target.nodeType === Node.ELEMENT_NODE &&
    Element.prototype.closest.call(target, selector)
  );
}

function getViewportOffset(viewport: HTMLElement, clientX: number, clientY: number): Point {
  const rect = viewport.getBoundingClientRect();
  return { x: clientX - (rect.left + rect.width / 2), y: clientY - (rect.top + rect.height / 2) };
}

/** Whether the focused element takes typed text, where Space must stay a space. */
function isTyping() {
  return document.activeElement?.matches('input, textarea, select, [contenteditable]') === true;
}

const viewport =
  'relative min-h-0 flex-1 touch-none overflow-hidden outline-none select-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-brand)]';

const Backdrops: Readonly<Record<Backdrop, string>> = {
  dots: 'bg-canvas bg-[radial-gradient(var(--color-canvas-dot)_1px,transparent_1.2px)] bg-size-[16px_16px]',
  checkered:
    'bg-checker-a bg-[conic-gradient(var(--color-checker-b)_25%,transparent_0_50%,var(--color-checker-b)_0_75%,transparent_0)] bg-size-[20px_20px]',
  wallpaper:
    'bg-[radial-gradient(circle_at_18%_22%,oklch(72%_0.17_330/0.9),transparent_45%),radial-gradient(circle_at_82%_30%,oklch(70%_0.15_230/0.9),transparent_50%),radial-gradient(circle_at_50%_95%,oklch(78%_0.16_70/0.9),transparent_55%),linear-gradient(160deg,oklch(45%_0.12_280),oklch(35%_0.1_250))]',
};

const artboardLayer = 'absolute inset-0 size-full';

const pill = 'h-6 gap-1.5 rounded-full bg-background px-3 text-foreground shadow-md';

const statusPosition =
  'pointer-events-none absolute top-14 [[data-rulers=true]>&]:mt-4 left-1/2 max-w-[90%] -translate-x-1/2 @md/stage:top-4.5 @md/stage:max-w-[calc(100%-17rem)]';

const statusDot = 'size-1.5 shrink-0 rounded-full';

const numericText = 'font-mono tabular-nums';

const nameTag =
  'pointer-events-none absolute -translate-y-[calc(100%+4px)] rounded-sm px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap';

const handle =
  'absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] border-[1.5px] border-brand bg-white shadow-xs';

const HandleCursors: Readonly<Record<HandleCorner, string>> = {
  nw: 'cursor-nwse-resize',
  se: 'cursor-nwse-resize',
  ne: 'cursor-nesw-resize',
  sw: 'cursor-nesw-resize',
};
