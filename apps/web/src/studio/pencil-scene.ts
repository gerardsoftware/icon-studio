// Icon Studio's artboard as one editable OpenPencil scene. Every recipe layer owns a persistent node, so the
// editor measures and hit tests the graph and projects its edits into the shared renderer.
//
// The page is the 1024-point artboard, origin top left. Each image layer is a fill-less, unclipped frame (its
// "wrapper") placed and turned as the core renderer places the art's frame; its content (imported vectors, a
// raster rectangle, or the squircle of a fill-only layer) sits inside it at the art's size for the current scale.
// A group is an unclipped frame over the whole artboard that holds its layers' wrappers. Recipe layers are top
// first and page children paint bottom first, so both lists run in reverse.

import { BlendModes, canImportVector, colorAlpha, getSquirclePath, shapeSvg } from '@icon-studio/core/browser';
import type { BlendMode, GroupLayerSpec, ImageLayerSpec, LayerSpec, NativeRecipe } from '@icon-studio/core/browser';
import { exportBounds } from '@open-pencil/core/io/formats/raster';
import { createSVGNodesFromImport, prepareSVGImport } from '@open-pencil/core/io/formats/svg';
import { regenerateFillGeometry } from '@open-pencil/core/vector';
import { SceneGraph } from '@open-pencil/scene-graph';
import type { Fill, BlendMode as PencilBlendMode, SceneNode } from '@open-pencil/scene-graph';
import { getWorldMatrix } from '@open-pencil/scene-graph/coordinate';
import { transformedRectBounds, visualBoundsToRect } from '@open-pencil/scene-graph/geometry';
import type { VisualBounds } from '@open-pencil/scene-graph/geometry';
import { computeImageHash } from '@open-pencil/scene-graph/images';
import Matrix from '@open-pencil/scene-graph/matrix';
import type { Rect } from '@open-pencil/scene-graph/primitives';
import { scaleNodeChanges } from '@open-pencil/scene-graph/scaling';
import { looseSegments } from '@open-pencil/scene-graph/vector-network';

import {
  CanvasPoints,
  FullInk,
  MaxLayerOffset,
  MaxLayerScale,
  MinLayerScale,
  getLayerBox,
  getNaturalScale,
  hitTest,
  listCanvasItems,
  layoutChanges,
} from '#studio/canvas-geometry';
import type { CanvasItem, ImageSize, LayerBox, LayerMeasure, LayerTransform, Point } from '#studio/canvas-geometry';
import { ImageCache, readSourceBytes, resolveSource } from '#studio/layer-art';
import type { ImageSource } from '#studio/layer-art';
import { restyle } from '#studio/shape';
import { isImageLayer, isLocked } from '#studio/state';
import type { StudioState } from '#studio/state';

const Percent = 100;
const ArtboardCenter = CanvasPoints / 2;
const MaxRotation = 360;
/** The core renderer's scale for a layer without art, and for an SVG whose size it cannot read. */
const ShapeScale = 80;
const UnknownSvgScale = 80;
const UnknownRasterScale = 100;
const SvgMimeType = 'image/svg+xml';
/** Layout values read back from the graph keep this many decimals, dropping floating-point noise. */
const LayoutPrecision = 1e6;
const AspectTolerance = 1e-6;
const SvgNamespace = 'http://www.w3.org/2000/svg';

const PencilModes: Readonly<Record<BlendMode, PencilBlendMode>> = {
  normal: 'NORMAL',
  multiply: 'MULTIPLY',
  screen: 'SCREEN',
  overlay: 'OVERLAY',
  darken: 'DARKEN',
  lighten: 'LIGHTEN',
  'color-dodge': 'COLOR_DODGE',
  'color-burn': 'COLOR_BURN',
  'hard-light': 'HARD_LIGHT',
  'soft-light': 'SOFT_LIGHT',
  difference: 'DIFFERENCE',
  exclusion: 'EXCLUSION',
  hue: 'HUE',
  saturation: 'SATURATION',
  color: 'COLOR',
  luminosity: 'LUMINOSITY',
  // OpenPencil has no plus-lighter; linear dodge adds the same way but clamps per channel.
  'plus-lighter': 'LINEAR_DODGE',
};

const BlendNames = new Map<PencilBlendMode, BlendMode>();
for (const mode of BlendModes) {
  BlendNames.set(PencilModes[mode], mode);
}

type ContentKind = 'vector' | 'raster' | 'shape';

/** What a layer's content is made from: rebuilt only when one of these changes. */
interface ContentRequest {
  readonly kind: ContentKind;
  readonly source: ImageSource | undefined;
  /** The layer's `fill`, serialized: it recolors vectors and draws shapes. */
  readonly fill: string;
}

interface Content extends ContentRequest {
  /** The art's intrinsic size, or `null` when unknown and the frame fills the artboard. */
  readonly natural: ImageSize | null;
  /** The art's frame at 100% scale, in artboard points. */
  readonly frame: ImageSize;
  readonly defaultScale: number;
  readonly rootId: string | undefined;
  /** Every content node at 100% scale, root first: rescaling starts from these, so it never drifts. */
  readonly snapshots: ReadonlyArray<SceneNode>;
  /** The nodes that draw, for measuring what the art paints. */
  readonly leafIds: ReadonlyArray<string>;
  /** What the content paints at 100% scale, in the wrapper's coordinates; `null` when it paints nothing. */
  readonly ink: Rect | null;
  /** Whether the graph holds the art's true outline, so ink and hits come from it rather than the image probe. */
  readonly outlined: boolean;
  /** The fill color's alpha, which the core renderer multiplies into the art. */
  readonly alpha: number;
  /** The scale factor the content nodes hold now. */
  factor: number;
}

interface PencilPointEdit {
  readonly id: string;
  readonly project: (layer: ImageLayerSpec) => ImageLayerSpec;
  readonly cancel: () => void;
}

interface ImageEntry {
  readonly kind: 'image';
  readonly id: string;
  spec: ImageLayerSpec;
  path: string;
  content: Content;
}

interface GroupEntry {
  readonly kind: 'group';
  readonly id: string;
  spec: GroupLayerSpec;
  path: string;
  children: Array<ImageEntry>;
}

type Entry = ImageEntry | GroupEntry;

interface Slot {
  readonly spec: LayerSpec;
  readonly path: string;
  readonly request: ContentRequest | undefined;
  entry?: Entry;
  identity?: LayerSpec;
  restoreId?: string;
}

/**
 * The active design's artboard. Transactions address existing nodes by layer identity.
 * Standalone recipe imports through `sync` can also match layers without editor identity.
 */
export class PencilScene {
  readonly graph = new SceneGraph();
  readonly pageId: string;
  /** Top-level recipe index to the layer's node: an image layer's wrapper, or a group's frame. */
  layerIds: ReadonlyMap<number, string> = new Map();
  /** Top-level layers as the canvas selects them, top first, with boxes in artboard fractions. */
  items: ReadonlyArray<CanvasItem> = [];
  /** Each image layer's layout as the graph holds it, by recipe path (`layers.0`, `layers.1.layers.0`). */
  transforms: ReadonlyMap<string, LayerTransform> = new Map();
  #entries: Array<Entry> = [];
  #specs = new WeakMap<LayerSpec, Entry>();
  readonly #ids = new WeakMap<LayerSpec, string>();
  #locked = new Set<number>();
  #images: ImageCache | undefined;
  #ignoreOpacity = false;
  #files?: StudioState['files'];

  constructor() {
    const page = this.graph.getPages()[0];
    if (!page) {
      throw new Error('OpenPencil created a document without a page');
    }
    this.pageId = page.id;
  }

  sync(state: StudioState, images: ImageCache, ignoreOpacity: boolean): void {
    this.#write(state, images, ignoreOpacity, false);
  }

  /** Replacing an image also changes its reset value, while retaining the same layer. */
  retainLayer(index: number, identity: LayerSpec | undefined) {
    const id = this.layerIds.get(index);
    if (id && identity) {
      this.#ids.set(identity, id);
    }
  }

  /** Active documents track identity by the same reset anchor that follows a layer through history. */
  commit(state: StudioState, ignoreOpacity: boolean) {
    this.#write(state, this.#images ?? new ImageCache(() => {}), ignoreOpacity, true);
    return this.project(state.config.recipe);
  }

  readonly #measureListeners = new Set<() => void>();
  subscribeMeasurements = (listener: () => void) => {
    this.#measureListeners.add(listener);
    return () => this.#measureListeners.delete(listener);
  };
  readItems = () => this.items;

  measure(images: ImageCache) {
    this.#images = images;
    this.#measure();
    for (const notify of this.#measureListeners) {
      notify();
    }
  }

  #pointEdit?: PencilPointEdit;

  beginPoints(edit: PencilPointEdit) {
    this.#pointEdit?.cancel();
    this.#pointEdit = edit;
    return () => {
      if (this.#pointEdit !== edit) {
        return;
      }
      this.#pointEdit = undefined;
      edit.cancel();
    };
  }

  /** Read paint order, presentation and sparse layouts from the graph. Keep recipe-only material and source data. */
  project(recipe: NativeRecipe): NativeRecipe {
    const layers = this.#projectChildren(this.pageId, this.#entries);
    return layers.length === (recipe.layers?.length ?? 0) && layers.every((layer, i) => layer === recipe.layers?.[i])
      ? recipe
      : { ...recipe, layers };
  }

  #projectChildren(parent: string, entries: ReadonlyArray<Entry>): Array<LayerSpec> {
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    return this.graph
      .getChildren(parent)
      .toReversed()
      .map((node) => {
        const entry = byId.get(node.id);
        if (!entry) {
          throw new Error('Unknown artboard layer');
        }
        const alpha = entry.kind === 'image' ? entry.content.alpha : 1;
        const expected = presentation(entry.spec, entry.path, alpha);
        let layer = entry.spec;
        if (node.name !== expected.name) {
          layer = { ...layer, name: node.name };
        }
        if (node.visible !== expected.visible) {
          layer = { ...layer, visible: node.visible };
        }
        if (alpha && node.opacity !== expected.opacity) {
          layer = { ...layer, opacity: round((node.opacity * Percent) / alpha) };
        }
        if (node.blendMode !== expected.blendMode) {
          const blendMode = BlendNames.get(node.blendMode) ?? 'normal';
          layer = { ...layer, blendMode };
        }
        if (entry.kind === 'image' && layer.type !== 'group') {
          if (this.#pointEdit?.id === node.id) {
            layer = this.#pointEdit.project(layer);
          }
          const expectedLayout = layoutOf(layer, entry.content);
          const changes = layoutChanges(
            {
              x: round(expectedLayout.x),
              y: round(expectedLayout.y),
              scale: round(expectedLayout.scale),
              rotation: round(expectedLayout.rotation ?? 0),
            },
            this.#readTransform(entry),
          );
          if (Object.keys(changes).length) {
            layer = { ...layer, layout: { ...layer.layout, ...changes } };
          }
        } else if (entry.kind === 'group' && layer.type === 'group') {
          const children = this.#projectChildren(entry.id, entry.children).filter(isImageLayer);
          const previous = layer.layers;
          if (children.some((child, i) => child !== previous?.[i]) || children.length !== (previous?.length ?? 0)) {
            layer = { ...layer, layers: children };
          }
        }
        return layer;
      });
  }

  #write(state: StudioState, images: ImageCache, ignoreOpacity: boolean, active: boolean) {
    this.#pointEdit?.cancel();
    this.#pointEdit = undefined;
    this.#originals.clear();
    this.#images = images;
    this.#ignoreOpacity = ignoreOpacity;
    const recipe = state.config.recipe;
    const layers = recipe.layers ?? [];

    // Most transactions touch only one layer. Resolve just the changed sources, leaving every
    // other node (and its vector network) untouched. Structural changes use the ordered slots below.
    if (
      active &&
      this.#files === state.files &&
      this.#entries.length === layers.length &&
      layers.every((layer, index) => {
        const identity = state.initialLayers[index];
        const entry = this.#entries[index];
        return identity && entry?.kind === 'image' && layer.type !== 'group' && this.#ids.get(identity) === entry.id;
      })
    ) {
      let contentChanged = false;
      for (const [index, spec] of layers.entries()) {
        const entry = this.#entries[index];
        if (entry?.kind !== 'image' || spec.type === 'group') {
          continue;
        }
        const locked = isLocked(state, index);
        if (entry.spec === spec && this.#locked.has(index) === locked) {
          continue;
        }
        if (locked) {
          this.#locked.add(index);
        } else {
          this.#locked.delete(index);
        }
        const request = requestContent(state.files, spec);
        contentChanged ||= !sameContent(entry.content, request);
        this.#syncImage({ entry, spec, path: entry.path, request }, spec, this.pageId, locked);
      }
      if (contentChanged) {
        this.#pruneImages();
      }
      this.#measure();
      return;
    }
    this.#files = state.files;
    const slots = layers.map((spec, index): Slot & { children: Array<Slot & { readonly spec: ImageLayerSpec }> } => {
      const path = `layers.${index}`;
      const identity = active ? state.initialLayers[index] : undefined;
      const children =
        spec.type === 'group'
          ? (spec.layers ?? []).map((child, childIndex) => ({
              spec: child,
              identity: identity?.type === 'group' ? identity.layers?.[childIndex] : undefined,
              path: `${path}.layers.${childIndex}`,
              request: requestContent(state.files, child),
            }))
          : [];
      return {
        spec,
        path,
        identity,
        request: spec.type === 'group' ? undefined : requestContent(state.files, spec),
        children,
      };
    });
    const flat = slots.flatMap((slot) => [slot, ...slot.children]);
    const previous = this.#entries.flatMap((entry) => (entry.kind === 'group' ? [entry, ...entry.children] : [entry]));
    if (active) {
      const byId = new Map(previous.map((entry) => [entry.id, entry]));
      for (const slot of flat) {
        const id = slot.identity && this.#ids.get(slot.identity);
        if (id) {
          slot.entry = byId.get(id);
          slot.restoreId = id;
        }
      }
    } else {
      matchEntries(flat, previous, this.#specs);
    }

    this.#locked = new Set(layers.flatMap((_, index) => (isLocked(state, index) ? [index] : [])));
    const next = slots.map((slot, index): Entry => {
      const locked = this.#locked.has(index);
      let entry: Entry;
      if (slot.spec.type === 'group') {
        const group =
          (slot.entry?.kind === 'group' ? slot.entry : undefined) ??
          this.#createGroup(slot.spec, slot.path, slot.restoreId);
        slot.entry = group;
        group.spec = slot.spec;
        group.path = slot.path;
        group.children = slot.children.map((child) => this.#syncImage(child, child.spec, group.id, locked));
        this.#placeGroup(group, locked);
        entry = group;
      } else {
        entry = this.#syncImage(slot, slot.spec, this.pageId, locked);
      }
      return entry;
    });

    // Reparent and order first: a removed group must not take a surviving layer down with it.
    this.#order(this.pageId, next);
    for (const entry of next) {
      if (entry.kind === 'group') {
        this.#order(entry.id, entry.children);
      }
    }
    for (const slot of flat) {
      if (slot.identity && slot.entry) {
        this.#ids.set(slot.identity, slot.entry.id);
      }
    }
    const kept = new Set(flat.map((slot) => slot.entry));
    for (const entry of previous) {
      if (!kept.has(entry)) {
        this.graph.deleteNode(entry.id);
      }
    }
    this.#entries = next;
    this.#specs = new WeakMap(flat.flatMap((slot) => (slot.entry ? [[slot.spec, slot.entry] as const] : [])));
    this.#pruneImages();

    this.layerIds = new Map(next.map((entry, index) => [index, entry.id]));
    this.#measure();
  }

  readonly #originals = new Map<number, LayerTransform>();

  cancelLayouts() {
    if (!this.#originals.size) {
      return;
    }
    this.applyLayouts(this.#originals);
    this.#originals.clear();
  }

  applyLayouts(layouts: ReadonlyMap<number, LayerTransform>): void {
    let changed = false;
    for (const [index, layout] of layouts) {
      const entry = this.#entries[index];
      if (entry?.kind !== 'image') {
        continue;
      }
      if (!this.#originals.has(index)) {
        this.#originals.set(index, this.#readTransform(entry));
      }
      this.#place(entry, clampTransform(layout));
      changed = true;
    }
    if (changed) {
      this.#measure();
    }
  }

  /** The top-level image layer's layout as the graph holds it, or `undefined` for a group or no layer. */
  readLayout(index: number): LayerTransform | undefined {
    const entry = this.#entries[index];
    return entry?.kind === 'image' ? this.#readTransform(entry) : undefined;
  }

  /** The topmost unlocked layer that paints at `point` (artboard fractions), as its top-level recipe index. */
  pick(point: Point): number | undefined {
    const at = { x: point.x * CanvasPoints, y: point.y * CanvasPoints };
    const item = hitTest(this.items, point, (candidate) => {
      if (this.#locked.has(candidate.index)) {
        return false;
      }
      const entry = this.#entries[candidate.index];
      if (entry?.kind === 'image') {
        return this.#paints(entry, at);
      }
      return (
        entry?.children.some(
          (child) =>
            child.spec.visible !== false &&
            (this.#ignoreOpacity || (child.spec.opacity ?? 100) > 0) &&
            this.#hasInk(child) &&
            this.#paints(child, at),
        ) ?? false
      );
    });
    return item?.index;
  }

  dispose(): void {
    this.#pointEdit?.cancel();
    this.#pointEdit = undefined;
    for (const child of this.graph.getChildren(this.pageId)) {
      this.graph.deleteNode(child.id);
    }
    this.graph.images.clear();
    this.#originals.clear();
    this.#entries = [];
    this.#specs = new WeakMap();
    this.#locked.clear();
    this.#images = undefined;
    this.#files = undefined;
    this.layerIds = new Map();
    this.items = [];
    this.transforms = new Map();
  }

  // ── Layers ──

  #frame(parent: string, id: string | undefined, properties: Partial<SceneNode>) {
    return id
      ? this.graph.createNodeWithId(id, 'FRAME', parent, properties)
      : this.graph.createNode('FRAME', parent, properties);
  }

  #createGroup(spec: GroupLayerSpec, path: string, restoreId?: string): GroupEntry {
    const node = this.#frame(this.pageId, restoreId, {
      name: spec.name ?? path,
      x: 0,
      y: 0,
      width: CanvasPoints,
      height: CanvasPoints,
      fills: [],
      clipsContent: false,
    });
    return { kind: 'group', id: node.id, spec, path, children: [] };
  }

  #placeGroup(group: GroupEntry, locked: boolean) {
    this.graph.updateNode(group.id, {
      ...presentation(group.spec, group.path, 1),
      x: 0,
      y: 0,
      width: CanvasPoints,
      height: CanvasPoints,
      rotation: 0,
      locked,
    });
  }

  #syncImage(slot: Slot, spec: ImageLayerSpec, parentId: string, locked: boolean): ImageEntry {
    const request = slot.request ?? { kind: 'shape', source: undefined, fill: 'null' };
    let entry = slot.entry?.kind === 'image' ? slot.entry : undefined;
    if (
      entry &&
      entry.spec === spec &&
      entry.path === slot.path &&
      sameContent(entry.content, request) &&
      this.graph.getNode(entry.id)?.locked === locked &&
      this.#holds(entry)
    ) {
      return entry;
    }
    if (!entry) {
      const node = this.#frame(parentId, slot.restoreId, {
        name: spec.name ?? slot.path,
        fills: [],
        clipsContent: false,
      });
      const content = this.#buildContent(request, spec, node.id);
      entry = { kind: 'image', id: node.id, spec, path: slot.path, content };
    } else if (!sameContent(entry.content, request) || !this.#holds(entry)) {
      const next = this.#buildContent(request, spec, entry.id);
      entry.content = this.#replaceContent(entry.content, next);
    }
    entry.spec = spec;
    entry.path = slot.path;
    this.graph.updateNode(entry.id, { ...presentation(spec, slot.path, entry.content.alpha), locked });
    this.#place(entry, layoutOf(spec, entry.content));
    slot.entry = entry;
    return entry;
  }

  /** Reuse a path's node IDs across restyles, point edits and history replay. Rebuild only changed topology. */
  #replaceContent(previous: Content, next: Content): Content {
    const old = previous.snapshots;
    const compatible =
      old.length === next.snapshots.length &&
      old.every((node, i) => {
        const replacement = next.snapshots[i];
        return (
          this.graph.getNode(node.id) &&
          node.type === replacement?.type &&
          node.childIds.length === replacement.childIds.length
        );
      });
    if (!compatible || !previous.rootId || !next.rootId) {
      if (previous.rootId) {
        this.graph.deleteNode(previous.rootId);
      }
      return next;
    }
    const ids = new Map<string, string>();
    const snapshots = next.snapshots.map((replacement, i) => {
      const original = old[i];
      if (!original) {
        throw new Error('Missing layer content');
      }
      const { id, parentId, childIds } = original;
      ids.set(replacement.id, id);
      const snapshot = { ...replacement, id, parentId, childIds };
      this.graph.updateNode(id, snapshot);
      return snapshot;
    });
    this.graph.deleteNode(next.rootId);
    return { ...next, rootId: previous.rootId, snapshots, leafIds: next.leafIds.map((id) => ids.get(id) ?? id) };
  }

  /** Whether the wrapper still holds its content, which an outside edit to the graph may have removed. */
  #holds(entry: ImageEntry) {
    const { rootId } = entry.content;
    return rootId === undefined || this.graph.getNode(rootId)?.parentId === entry.id;
  }

  /** Moves `entries` under `parentId` in paint order: the recipe's last layer first. */
  #order(parentId: string, entries: ReadonlyArray<Entry>) {
    const ids = entries.map((entry) => entry.id).toReversed();
    for (const [index, id] of ids.entries()) {
      const parent = this.graph.getNode(parentId);
      if (parent?.childIds[index] !== id) {
        this.graph.insertChildAt(id, parentId, index);
      }
    }
  }

  /** Places the wrapper and scales its content for the entry's transform. */
  #place(entry: ImageEntry, transform: LayerTransform) {
    const { content } = entry;
    const factor = transform.scale / Percent;
    const width = content.frame.width * factor;
    const height = content.frame.height * factor;
    const centerX = ArtboardCenter + (transform.x / Percent) * CanvasPoints;
    const centerY = ArtboardCenter + (transform.y / Percent) * CanvasPoints;
    this.graph.updateNode(entry.id, {
      x: centerX - width / 2,
      y: centerY - height / 2,
      width,
      height,
      rotation: transform.rotation ?? 0,
    });
    if (content.factor !== factor) {
      for (const snapshot of content.snapshots) {
        if (this.graph.getNode(snapshot.id)) {
          this.graph.updateNode(snapshot.id, scaleNodeChanges(snapshot, factor, true));
        }
      }
      content.factor = factor;
    }
  }

  #readTransform(entry: ImageEntry): LayerTransform {
    const node = this.graph.getNode(entry.id);
    if (!node) {
      return layoutOf(entry.spec, entry.content);
    }
    const { frame } = entry.content;
    const transform = {
      x: round(((node.x + node.width / 2 - ArtboardCenter) / CanvasPoints) * Percent),
      y: round(((node.y + node.height / 2 - ArtboardCenter) / CanvasPoints) * Percent),
      scale: round((node.width / frame.width) * Percent),
    };
    return entry.spec.layout?.rotation === undefined && node.rotation === 0
      ? transform
      : { ...transform, rotation: round(node.rotation) };
  }

  // ── Content ──

  #buildContent(request: ContentRequest, spec: ImageLayerSpec, wrapperId: string): Content {
    const fill = spec.fill;
    const color = fill?.type === 'solid' ? fill.color : undefined;
    const alpha = color === undefined ? 1 : colorAlpha(color);
    const empty = { ...request, rootId: undefined, snapshots: [], leafIds: [], ink: null, alpha, factor: 1 };

    if (request.kind === 'shape') {
      const frame = { width: CanvasPoints, height: CanvasPoints };
      const shape = { ...empty, natural: null, frame, defaultScale: ShapeScale, outlined: true };
      if (!fill || fill.type === 'none') {
        return shape;
      }
      const imported = this.#importSvg(squircleMarkup(fill), frame, spec.name, wrapperId, color);
      return { ...shape, ...imported };
    }

    const source = request.source;
    const bytes = source && tryReadBytes(source);
    const measured = source && this.#images?.measure(source);
    const natural = measured && measured.width > 0 && measured.height > 0 ? measured : null;
    const frame = fitFrame(natural);
    if (request.kind === 'vector') {
      const defaultScale = getNaturalScale(natural, UnknownSvgScale);
      const base = { ...empty, natural, frame, defaultScale };
      if (!bytes) {
        return { ...base, outlined: false };
      }
      const svg = new TextDecoder().decode(bytes);
      // A masked stroke draws the same outline more than once. Edit one network and
      // measure the painted bounds from the full SVG, which also feeds the renderer.
      const shape = spec.artwork?.shape;
      const aligned = shape?.strokePosition && shape.strokePosition !== 'center';
      const geometry = aligned ? restyle(shapeSvg({ ...shape, strokePosition: 'center' }), svg) : undefined;
      const faithful = !aligned && natural !== null && canImportVector(svg);
      const imported = this.#importSvg(geometry ?? svg, frame, spec.name, wrapperId, color, faithful);
      const outlined = faithful && imported.exact;
      return { ...base, ...imported, outlined };
    }

    const defaultScale = getNaturalScale(natural, UnknownRasterScale);
    const base = { ...empty, natural, frame, defaultScale, outlined: false };
    if (!bytes) {
      return base;
    }
    const hash = computeImageHash(bytes);
    this.graph.images.set(hash, bytes);
    const imageFill: Fill = {
      type: 'IMAGE',
      color: { r: 0, g: 0, b: 0, a: 0 },
      opacity: 1,
      visible: true,
      imageHash: hash,
      imageScaleMode: 'FILL',
    };
    const node = this.graph.createNode('RECTANGLE', wrapperId, {
      name: spec.name ?? 'Image',
      x: 0,
      y: 0,
      width: frame.width,
      height: frame.height,
      fills: [imageFill],
    });
    return {
      ...base,
      rootId: node.id,
      snapshots: [{ ...node }],
      leafIds: [node.id],
      ink: { x: 0, y: 0, width: frame.width, height: frame.height },
    };
  }

  /**
   * Imports `svg` fitted to `frame` and moves it into the wrapper at 100% scale. `exact` reports whether every
   * step kept the drawing as the core renderer draws it; the content is kept either way.
   */
  #importSvg(
    svg: string,
    frame: ImageSize,
    name: string | undefined,
    wrapperId: string,
    color: string | undefined,
    faithful = true,
  ): Pick<Content, 'rootId' | 'snapshots' | 'leafIds' | 'ink'> & { readonly exact: boolean } {
    const none = { rootId: undefined, snapshots: [], leafIds: [], ink: null, exact: false };
    const before = new Set(this.graph.getNode(this.pageId)?.childIds);
    let root: SceneNode | null;
    let exact = faithful;
    try {
      const data = prepareSVGImport(svg, { fit: frame });
      if (!data) {
        return none;
      }
      // Off-aspect art draws centered in its frame, as `preserveAspectRatio` places it.
      exact &&= data.sized && isClose(data.width / data.height, frame.width / frame.height);
      // Import on the page, unmoved and visible, so what it paints measures in the content's own coordinates.
      root = createSVGNodesFromImport(this.graph, this.pageId, data, {
        transparentFrame: true,
        name,
        x: (frame.width - data.width) / 2,
        y: (frame.height - data.height) / 2,
      });
    } catch {
      for (const child of this.graph.getChildren(this.pageId)) {
        if (!before.has(child.id)) {
          this.graph.deleteNode(child.id);
        }
      }
      return none;
    }
    if (!root) {
      return { ...none, exact };
    }
    const nodes = this.#subtree(root.id);
    exact &&= keepFillRules(this.graph, nodes);
    if (color !== undefined) {
      exact &&= recolor(this.graph, nodes, color);
    }
    if (root.type === 'FRAME') {
      // The browser clips art it draws as an image to the SVG's viewport; faithful vectors overflow it.
      this.graph.updateNode(root.id, { clipsContent: !exact });
    }
    const leafIds = nodes.filter((node) => node.type !== 'FRAME' && node.type !== 'GROUP').map((node) => node.id);
    const bounds = leafIds.length > 0 ? exportBounds(this.graph, leafIds) : null;
    this.graph.insertChildAt(root.id, wrapperId, 0);
    return {
      rootId: root.id,
      snapshots: this.#subtree(root.id).map((node) => ({ ...node })),
      leafIds,
      ink: bounds && visualBoundsToRect(bounds),
      exact,
    };
  }

  #subtree(rootId: string): Array<SceneNode> {
    const nodes: Array<SceneNode> = [];
    const pending = [rootId];
    for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
      const node = this.graph.getNode(id);
      if (node) {
        nodes.push(node);
        pending.push(...node.childIds);
      }
    }
    return nodes;
  }

  /** Drops image data no node paints any more. */
  #pruneImages() {
    const used = new Set<string>();
    for (const node of this.graph.getAllNodes()) {
      for (const paint of [...node.fills, ...node.strokes]) {
        if (paint.imageHash) {
          used.add(paint.imageHash);
        }
      }
    }
    for (const hash of this.graph.images.keys()) {
      if (!used.has(hash)) {
        this.graph.images.delete(hash);
      }
    }
  }

  // ── Measuring and hit testing ──

  #measure() {
    const measures = new Map<string, LayerMeasure>();
    const transforms = new Map<string, LayerTransform>();
    for (const entry of this.#entries.flatMap((item) => (item.kind === 'group' ? item.children : [item]))) {
      measures.set(entry.path, { box: this.#box(entry), hasInk: this.#hasInk(entry) });
      transforms.set(entry.path, this.#readTransform(entry));
    }
    const fallback: LayerMeasure = { box: toLayerBox({ minX: 0, minY: 0, maxX: 0, maxY: 0 }), hasInk: false };
    this.items = listCanvasItems(
      this.#entries.map((entry) => entry.spec),
      (_, path) => measures.get(path) ?? fallback,
      this.#ignoreOpacity,
    );
    this.transforms = transforms;
  }

  #hasInk(entry: ImageEntry) {
    const { content } = entry;
    if (content.outlined || !content.source) {
      return content.ink !== null;
    }
    return this.#images?.getInk(content.source) !== 'empty';
  }

  /** The layer's visible box in artboard fractions. */
  #box(entry: ImageEntry): LayerBox {
    const { content } = entry;
    const transform = this.#readTransform(entry);
    const node = this.graph.getNode(entry.id);
    if (content.outlined && content.ink && node) {
      // Rotated outlines measure tighter than their turned box.
      const drawn = transform.rotation ? exportBounds(this.graph, [...content.leafIds]) : null;
      if (drawn) {
        return toLayerBox(drawn);
      }
      const ink = scaleRect(content.ink, content.factor);
      return toLayerBox(transformedRectBounds(getWorldMatrix(node, this.graph), ink));
    }
    const images = this.#images;
    if (content.source && images) {
      const ink = images.getInk(content.source);
      return (
        images.rotatedBounds(content.source, transform) ??
        getLayerBox(transform, content.natural, ink && ink !== 'empty' ? ink : FullInk)
      );
    }
    return getLayerBox(transform, content.natural);
  }

  /** Whether the layer paints at `at`, in artboard points. */
  #paints(entry: ImageEntry, at: Point) {
    const { content } = entry;
    if (content.outlined) {
      return this.graph.hitTestDeep(at.x, at.y, entry.id) !== null;
    }
    const node = this.graph.getNode(entry.id);
    const inverse = node && Matrix.invert(getWorldMatrix(node, this.graph));
    if (!content.source || !node || !inverse || !this.#images) {
      return true;
    }
    const local = Matrix.mapPoint(inverse, at);
    return this.#images.paints(content.source, local.x / node.width, local.y / node.height);
  }
}

// ── Reconciling ──

function requestContent(files: StudioState['files'], layer: ImageLayerSpec): ContentRequest {
  const source = layer.src === undefined ? undefined : resolveSource(files, layer.src);
  const fill = JSON.stringify(layer.fill ?? null);
  if (!source) {
    return { kind: 'shape', source: undefined, fill };
  }
  return { kind: source.mimeType === SvgMimeType ? 'vector' : 'raster', source, fill };
}

function sameContent(content: ContentRequest, request: ContentRequest) {
  return content.kind === request.kind && content.source?.key === request.source?.key && content.fill === request.fill;
}

/**
 * Pairs each slot with a previous entry of the same kind, most certain match first: the same spec object, the
 * same `id`, the same place and art, the same art moved elsewhere, then the same place.
 */
function matchEntries(slots: ReadonlyArray<Slot>, previous: ReadonlyArray<Entry>, specs: WeakMap<LayerSpec, Entry>) {
  const claimed = new Set<Entry>();
  const kindOf = (slot: Slot) => (slot.spec.type === 'group' ? 'group' : 'image');
  const passes: Array<(slot: Slot, entry: Entry) => boolean> = [
    (slot, entry) => specs.get(slot.spec) === entry,
    (slot, entry) => slot.spec.id !== undefined && slot.spec.id === entry.spec.id,
    (slot, entry) => slot.path === entry.path && matchesArt(slot, entry),
    (slot, entry) => entry.kind === 'image' && matchesArt(slot, entry),
    (slot, entry) => slot.path === entry.path,
  ];
  for (const pass of passes) {
    for (const slot of slots) {
      if (slot.entry) {
        continue;
      }
      const entry = previous.find((item) => !claimed.has(item) && item.kind === kindOf(slot) && pass(slot, item));
      if (entry) {
        slot.entry = entry;
        claimed.add(entry);
      }
    }
  }
}

function matchesArt(slot: Slot, entry: Entry) {
  return entry.kind === 'group'
    ? slot.spec.type === 'group'
    : !!slot.request && sameContent(entry.content, slot.request);
}

function layoutOf(spec: ImageLayerSpec, content: Content): LayerTransform {
  const layout = spec.layout;
  return clampTransform({
    x: layout?.x ?? 0,
    y: layout?.y ?? 0,
    scale: layout?.scale ?? content.defaultScale,
    rotation: layout?.rotation,
  });
}

function clampTransform(transform: LayerTransform): LayerTransform {
  const clamped = {
    x: clamp(transform.x, -MaxLayerOffset, MaxLayerOffset),
    y: clamp(transform.y, -MaxLayerOffset, MaxLayerOffset),
    scale: clamp(transform.scale, MinLayerScale, MaxLayerScale),
  };
  return transform.rotation === undefined
    ? clamped
    : { ...clamped, rotation: clamp(transform.rotation, -MaxRotation, MaxRotation) };
}

/** The wrapper's visibility, opacity and blending, as the core renderer wraps a layer's art. */
function presentation(spec: LayerSpec, path: string, alpha: number): Partial<SceneNode> {
  const opacity = ((spec.opacity ?? 100) / Percent) * alpha;
  const mode = spec.blendMode ?? 'normal';
  // An SVG group without opacity or blending composites its layers straight onto what lies below.
  const blendMode = mode === 'normal' && opacity === 1 ? 'PASS_THROUGH' : PencilModes[mode];
  return { name: spec.name ?? path, visible: spec.visible !== false, opacity, blendMode };
}

// ── Paint ──

/** The core renderer's squircle for a layer without art, with its fill. */
function squircleMarkup(fill: NonNullable<ImageLayerSpec['fill']>) {
  const path = getSquirclePath(CanvasPoints);
  if (fill.type !== 'gradient') {
    const color = fill.type === 'solid' ? fill.color.slice(0, 7) : '#000000';
    return `<svg xmlns="${SvgNamespace}" width="${CanvasPoints}" height="${CanvasPoints}" viewBox="0 0 ${CanvasPoints} ${CanvasPoints}"><path d="${path}" fill="${color}"/></svg>`;
  }
  const { start, stop } = gradientLine(fill.angle);
  const stops = fill.stops
    .map(
      ({ offset, color }) =>
        `<stop offset="${offset}" stop-color="${color.slice(0, 7)}" stop-opacity="${colorAlpha(color)}"/>`,
    )
    .join('');
  const line = `x1="${start.x * CanvasPoints}" y1="${start.y * CanvasPoints}" x2="${stop.x * CanvasPoints}" y2="${stop.y * CanvasPoints}"`;
  return (
    `<svg xmlns="${SvgNamespace}" width="${CanvasPoints}" height="${CanvasPoints}" viewBox="0 0 ${CanvasPoints} ${CanvasPoints}">` +
    `<defs><linearGradient id="fill" gradientUnits="userSpaceOnUse" ${line}>${stops}</linearGradient></defs>` +
    `<path d="${path}" fill="url(#fill)"/></svg>`
  );
}

/** The core renderer's gradient line across a unit square, from an angle in degrees (180 runs top to bottom). */
function gradientLine(angle = 180) {
  const radians = ((angle % 360) * Math.PI) / 180;
  const x = Math.sin(radians);
  const y = -Math.cos(radians);
  const span = Math.abs(x) + Math.abs(y);
  const dx = Number((x * span).toFixed(12));
  const dy = Number((y * span).toFixed(12));
  return {
    start: { x: (1 - dx) / 2, y: (1 - dy) / 2 },
    stop: { x: (1 + dx) / 2, y: (1 + dy) / 2 },
  };
}

/**
 * Paints every visible paint of `nodes` in `hex`'s color, keeping each paint's own alpha: the core renderer's
 * color matrix does the same to the composited art, and the fill's alpha goes on the wrapper. Returns false when a
 * paint, such as an image, cannot take the color.
 */
function recolor(graph: SceneGraph, nodes: ReadonlyArray<SceneNode>, hex: string) {
  const rgb = {
    r: Number.parseInt(hex.slice(1, 3), 16) / 255,
    g: Number.parseInt(hex.slice(3, 5), 16) / 255,
    b: Number.parseInt(hex.slice(5, 7), 16) / 255,
  };
  let exact = true;
  const tint = <T extends Fill>(paint: T): T => {
    if (paint.type === 'SOLID') {
      return { ...paint, color: { ...rgb, a: paint.color.a } };
    }
    if (paint.type.startsWith('GRADIENT_') && paint.gradientStops) {
      return {
        ...paint,
        gradientStops: paint.gradientStops.map((stop) => ({ ...stop, color: { ...rgb, a: stop.color.a } })),
      };
    }
    exact &&= !paint.visible;
    return paint;
  };
  for (const node of nodes) {
    const network = node.vectorNetwork;
    const regions = network?.regions.map((region) =>
      region.fills ? { ...region, fills: region.fills.map(tint) } : region,
    );
    const changes: Partial<SceneNode> = { fills: node.fills.map(tint), strokes: node.strokes.map(tint) };
    if (network && regions) {
      changes.vectorNetwork = { ...network, regions };
    }
    graph.updateNode(node.id, changes);
  }
  return exact;
}

/**
 * OpenPencil draws a vector's fill rule from its fill geometry, which the importer leaves empty. Rebuilds that
 * geometry from each even-odd region. Returns false for a vector whose open segments the rebuilt geometry drops.
 */
function keepFillRules(graph: SceneGraph, nodes: ReadonlyArray<SceneNode>) {
  let kept = true;
  for (const node of nodes) {
    const network = node.vectorNetwork;
    const isEvenOdd = network?.regions.some((region) => region.windingRule === 'EVENODD') ?? false;
    if (!network || !isEvenOdd || node.fillGeometry.length > 0) {
      continue;
    }
    if (looseSegments(network).length > 0) {
      kept = false;
      continue;
    }
    // Any existing geometry tells OpenPencil to rebuild it; one outline per region replaces it.
    const placeholder = [{ windingRule: 'NONZERO' as const, commandsBlob: new Uint8Array() }];
    graph.updateNode(node.id, { fillGeometry: regenerateFillGeometry(network, placeholder) });
  }
  return kept;
}

// ── Geometry ──

/** The art's frame at 100% scale: its size fitted into the artboard by the longer side, or the whole artboard. */
function fitFrame(size: ImageSize | null): ImageSize {
  if (!size) {
    return { width: CanvasPoints, height: CanvasPoints };
  }
  const longest = Math.max(size.width, size.height);
  return { width: (size.width / longest) * CanvasPoints, height: (size.height / longest) * CanvasPoints };
}

function scaleRect(rect: Rect, factor: number): Rect {
  return { x: rect.x * factor, y: rect.y * factor, width: rect.width * factor, height: rect.height * factor };
}

function toLayerBox(bounds: VisualBounds): LayerBox {
  const { x, y, width, height } = visualBoundsToRect(bounds);
  const left = x / CanvasPoints;
  const top = y / CanvasPoints;
  const boxWidth = width / CanvasPoints;
  const boxHeight = height / CanvasPoints;
  return { left, top, width: boxWidth, height: boxHeight, centerX: left + boxWidth / 2, centerY: top + boxHeight / 2 };
}

function tryReadBytes(source: ImageSource) {
  try {
    return readSourceBytes(source);
  } catch {
    return undefined;
  }
}

function isClose(a: number, b: number) {
  return Math.abs(a - b) <= AspectTolerance * Math.max(Math.abs(a), Math.abs(b));
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function round(value: number) {
  const rounded = Math.round(value * LayoutPrecision) / LayoutPrecision;
  return Object.is(rounded, -0) ? 0 : rounded;
}
