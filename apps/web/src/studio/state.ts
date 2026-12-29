// Recipe projections and edit policy shared by the live OpenPencil document and offline recipe tools.
// Optional recipe keys that an edit removes are set to `undefined`; every boundary (engine, export, display)
// goes through JSON text, which drops them.

import {
  encodeBase64,
  listLayerEntries,
  MaxLayers,
  MaxOutputs,
  importSvgLayers,
  stripArtwork,
  writeDocument,
} from '@icon-studio/core/browser';
import type {
  BackgroundSpec,
  GlassEffectKey,
  GlassSpec,
  IconConfigV1,
  IconDocument,
  IconOutput,
  Shape,
  ImageLayerSpec,
  LayerSpec,
  LayoutSpec,
  NativeRecipe,
  TargetName,
  TargetOverride,
} from '@icon-studio/core/browser';

import { assetArtwork, assetParts, canInsert, rememberAssets, usageCount, withoutAsset } from '#studio/assets';
import type { StudioAsset } from '#studio/assets';
import { contains, editRange, groupName, matchingGroup, rangeIndices, validSelection } from '#studio/groups';
import type { GroupAction, LayerRange } from '#studio/groups';
import { editMono, monoRecipe, syncMono } from '#studio/mono';
import type { planOptimization } from '#studio/optimize';
import { normalizeOutputPath } from '#studio/output-path';
import type { OutputLocation } from '#studio/output-path';
import { materialize } from '#studio/layer-properties';
import { syncDark, darkEdit } from '#studio/dark';
import {
  activateVariant,
  editVariants,
  inheritedDesign,
  normalizeVariantIds,
  projectConfig,
  syncVariants,
} from '#studio/variants';
import type { VariantAction } from '#studio/variants';
import { editColors, forkBackgroundBindings, trackBindings } from '#studio/colors';
import type { ColorAction } from '#studio/colors';
import type { SnapGuide } from '#studio/canvas-geometry';
import { emptyHistory, recordHistory, redoHistory, undoHistory } from '#studio/history';
import { changeShape, readEditableShape, writeShape } from '#studio/shape';
import type { ShapeChange } from '#studio/shape';
import { editPathLayer } from '#studio/pencil-points';
import type { EditPathAction } from '#studio/pencil-points';
import type { History } from '#studio/history';
import type { PencilScene } from '#studio/pencil-scene';
import type { Preset } from '#presets/presets';

export type FileContent = string | Uint8Array;
export type Design = 'default' | 'dark' | 'mono';

/** The document an undo step restores. */
export interface StudioSnapshot {
  /** Per-property reset values, kept out of the recipe and moved with their layers. */
  readonly locked?: ReadonlySet<LayerSpec>;
  readonly guides?: ReadonlyArray<SnapGuide>;
  readonly initialLayers: ReadonlyArray<LayerSpec>;
  /** The initial layer object follows its layer through moves and renames. */
  readonly groupVisibility?: Partial<Record<string, ReadonlyMap<LayerSpec, 'show' | 'hide' | 'inherit'>>>;
  readonly config: IconConfigV1;
  /** Files referenced by path from the recipe, keyed relative to `icon.json`. */
  readonly files: ReadonlyMap<string, FileContent>;
  /** The shape the recipe arrived in, which picks the default export format. */
  readonly format: 'wrapped' | 'native';
  readonly presetId: string | null;
  /** Index of the selected top-level layer. */
  readonly selected: number | null;
  readonly range?: LayerRange;
  readonly design: Design;
  readonly variantId?: string;
}

/**
 * The document plus its undo history: `past` holds at most `MaxHistory` undo steps, oldest first; `future` holds redo
 * steps, the next one first; `lastEdit` is the merge key of the last recorded edit, so a repeat of it, such as a
 * slider drag, joins the same undo step. OpenPencil's `UndoManager` runs every change to them (see `#studio/history`).
 */
export interface StudioState extends StudioSnapshot, History<StudioSnapshot> {
  /** Live workspace only. Snapshots and exported documents never include the graph. */
  readonly scene?: PencilScene;
  readonly hoveredRange?: LayerRange;
}

export interface ImportedFile {
  readonly path: string;
  readonly content: FileContent;
}

export type AssetKind = 'background' | 'favicon' | 'monochrome';
export type LayerPatch = Partial<Pick<ImageLayerSpec, 'name' | 'opacity' | 'blendMode' | 'fill'>>;
export type PwaManifest = NonNullable<NonNullable<IconConfigV1['targets']>['pwa']>['manifest'];
export type TargetPatch = Partial<
  Pick<
    TargetOverride,
    | 'enabled'
    | 'enclosure'
    | 'foregroundScale'
    | 'padding'
    | 'variant'
    | 'dark'
    | 'monochrome'
    | 'standard'
    | 'maskable'
    | 'appleTouch'
  >
>;
export type CustomExport = NonNullable<IconOutput['exports']>[number];
export type ExportFormat = 'wrapper' | 'native';

export type StyleEdit =
  | Extract<ColorAction, { type: 'set-color' | 'set-stroke-width' }>
  | {
      readonly type: 'update-layer';
      readonly index: number;
      readonly patch: LayerPatch;
      readonly stopSources?: ReadonlyArray<number | null>;
    }
  | { readonly type: 'update-glass'; readonly index: number; readonly glass: Partial<GlassSpec> }
  | { readonly type: 'set-glass-effect'; readonly index: number; readonly key: GlassEffectKey; readonly value: number }
  | { readonly type: 'reset-glass-effects'; readonly index: number }
  | { readonly type: 'override-property'; readonly index: number; readonly property: string; readonly scale?: number }
  | { readonly type: 'reset-property'; readonly index: number; readonly property: string }
  | { readonly type: 'inherit-property'; readonly index: number; readonly property: string };

export interface StyleTarget {
  readonly layer: number;
  readonly field?: number;
  readonly svg?: string;
}

type RangeStyle = {
  readonly type: 'style-range';
  readonly targets: ReadonlyArray<StyleTarget>;
  readonly edit: StyleEdit;
};

type EditorAction =
  | VariantAction
  | { readonly type: 'delete-asset' | 'insert-asset'; readonly asset: StudioAsset }
  | { readonly type: 'edit-assets'; readonly before: IconConfigV1; readonly changes: Partial<StudioSnapshot> }
  | { readonly type: 'declare-asset'; readonly config: IconConfigV1 }
  | { readonly type: 'reset-targets' }
  | { readonly type: 'set-output-path'; readonly target: OutputLocation; readonly path: string }
  | { readonly type: 'add-export' }
  | { readonly type: 'update-export'; readonly index: number; readonly patch: Partial<CustomExport> }
  | { readonly type: 'remove-export'; readonly index: number }
  | { readonly type: 'optimize'; readonly plan: NonNullable<ReturnType<typeof planOptimization>> }
  | { readonly type: 'set-guides'; readonly guides: ReadonlyArray<SnapGuide> }
  | { readonly type: 'reset-variant' }
  | {
      readonly type: 'duplicate-drag';
      readonly range: LayerRange;
      readonly layouts: ReadonlyMap<number, Partial<LayoutSpec>>;
    };

export type StudioAction =
  | EditPathAction
  | { readonly type: 'edit-shape'; readonly index: number; readonly change: ShapeChange }
  | EditorAction
  | StyleEdit
  | RangeStyle
  | GroupAction
  | ColorAction
  | { readonly type: 'rename-layer'; readonly index: number; readonly name: string }
  | { readonly type: 'undo' }
  | { readonly type: 'redo' }
  | {
      readonly type: 'replace-image';
      readonly index: number;
      readonly childIndex?: number;
      readonly file: ImportedFile;
    }
  /** Ends the current undo step, so the next edit to the same field starts a new one (a slider release). */
  | { readonly type: 'commit-history' }
  | { readonly type: 'load-preset'; readonly preset: Preset }
  | { readonly type: 'rename'; readonly name: string }
  | { readonly type: 'select-layer'; readonly index: number | null }
  | {
      readonly type: 'add-layer';
      readonly name: string;
      readonly source: string;
      readonly part?: { id: string; svg: string };
    }
  | { readonly type: 'add-layer'; readonly name: string; readonly file: ImportedFile; readonly shape?: Shape }
  | { readonly type: 'duplicate-layer'; readonly index: number }
  | { readonly type: 'delete-layer'; readonly index: number }
  | { readonly type: 'move-layer'; readonly index: number; readonly offset: -1 | 1; readonly distance?: number }
  | { readonly type: 'toggle-layer-visibility'; readonly index: number }
  | { readonly type: 'update-layout'; readonly index: number; readonly layout: Partial<LayoutSpec> }
  | {
      readonly type: 'set-background';
      readonly design?: 'default' | 'dark';
      readonly background: BackgroundSpec;
      readonly fallback?: boolean;
      readonly stopSources?: ReadonlyArray<number | null>;
    }
  | { readonly type: 'inherit-background' }
  | { readonly type: 'reset-fallback' }
  | { readonly type: 'set-asset'; readonly asset: AssetKind; readonly file: ImportedFile }
  | { readonly type: 'clear-asset'; readonly asset: AssetKind }
  | { readonly type: 'set-foreground-layer'; readonly name: string | null }
  | { readonly type: 'update-target'; readonly target: TargetName; readonly patch: TargetPatch }
  | { readonly type: 'update-target'; readonly target: 'pwa'; readonly patch: { readonly manifest: PwaManifest } }
  | { readonly type: 'reset-target'; readonly target: TargetName }
  | {
      readonly type: 'import';
      readonly recipe: { readonly config: IconConfigV1; readonly format: 'wrapped' | 'native' } | null;
      readonly files: ReadonlyArray<ImportedFile>;
    };

const RasterMimeTypes = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
]);

const ImageExtensions = new Set(['svg', 'png', 'jpg', 'jpeg']);

/** Undo keeps this many steps; older ones are dropped. */
export const MaxHistory = 50;

export function createStudioState(preset: Preset): StudioState {
  return { ...createSnapshot(preset), ...emptyHistory<StudioSnapshot>() };
}

/** Starts a new document boundary: the document stays, and undo can no longer reach past it. */
export function clearHistory(state: StudioState): StudioState {
  return { ...state, ...emptyHistory<StudioSnapshot>() };
}

/**
 * Applies an action and records undo history. Selection changes are not undo steps. An edit that repeats the last
 * one's merge key (the same slider or text field) joins its step, so a drag undoes in one go.
 */
export function studioReducer(state: StudioState, action: StudioAction): StudioState {
  return transactStudio(state, action, (next) => next);
}

type Plan = StudioState | { readonly document: StudioState; readonly mergeKey: string | null };

/** Resolve locks, bindings and variant inheritance first. History records only what the graph accepted. */
export function transactStudio(state: StudioState, action: StudioAction, commit: (next: StudioState) => StudioState) {
  const plan = planEdit(state, action);
  if (!('document' in plan)) {
    return plan === state ? state : commit(plan);
  }
  const next = commit(plan.document);
  return { ...next, ...recordHistory(state, getSnapshot(state), getSnapshot(next), plan.mergeKey, MaxHistory) };
}

function planEdit(state: StudioState, action: StudioAction): Plan {
  switch (action.type) {
    case 'select-variant':
      return editVariants(state, action);
    case 'add-variant':
    case 'rename-variant':
    case 'move-variant':
    case 'delete-variant':
      return recordChange(state, editVariants(state, action), null);
    case 'add-export':
    case 'update-export':
    case 'remove-export': {
      const { exports: files = [], ...other } = state.config.output ?? {};
      const next = [...files];
      let key = null;
      if (action.type === 'add-export') {
        if (files.length >= MaxOutputs) {
          return state;
        }
        const existing = new Set(files.map(({ file }) => file.toLowerCase()));
        let file = 'icon.svg';
        for (let number = 2; existing.has(file); number++) {
          file = `icon-${number}.svg`;
        }
        next.push({ file });
      } else {
        const current = files[action.index];
        if (!current) {
          return state;
        }
        if (action.type === 'remove-export') {
          next.splice(action.index, 1);
        } else {
          next[action.index] = { ...current, ...action.patch };
          key = `export:${action.index}:${Object.keys(action.patch).join(',')}`;
        }
      }
      const output = next.length ? { ...other, exports: next } : Object.keys(other).length ? other : undefined;
      return recordChange(state, { ...state, config: { ...state.config, output } }, key);
    }
    case 'set-output-path':
      return recordChange(state, setOutputPath(state, action.target, action.path), null);
    case 'reset-targets': {
      const { config } = setOutputPath(state);
      return recordChange(state, { ...state, config: { ...config, targets: undefined } }, null);
    }
    case 'edit-assets': {
      return action.before === state.config ? recordChange(state, { ...state, ...action.changes }, null) : state;
    }
    case 'delete-asset': {
      if (usageCount(action.asset)) {
        return state;
      }
      return recordChange(state, { ...state, config: withoutAsset(state.config, action.asset) }, null);
    }
    case 'insert-asset': {
      const { asset } = action;
      const parts = !asset.instances.length ? assetParts(assetArtwork(state.files, asset.source).svg) : undefined;
      if (state.design === 'mono' || !canInsert(state.config, asset, parts?.length)) {
        return state;
      }
      const range = asset.instances[0];
      let next = state;
      if (range) {
        next = editRange(state, { type: 'edit-range', command: 'duplicate', range }, applyTrackedEdit);
      } else if (parts) {
        for (const part of parts.toReversed()) {
          next = applyTrackedEdit(next, { type: 'add-layer', name: part.name, source: asset.source, part });
        }
        const groups = next.config.layerGroups ?? [];
        const folder = { id: crypto.randomUUID(), name: groupName(groups, asset.name), start: 0, count: parts.length };
        next = { ...next, range: folder, config: { ...next.config, layerGroups: [folder, ...groups] } };
      } else {
        next = applyTrackedEdit(state, { type: 'add-layer', name: asset.name, source: asset.source });
      }
      return recordChange(state, next, null);
    }
    case 'declare-asset': {
      return recordChange(state, { ...state, config: action.config }, null);
    }
    case 'optimize': {
      return state === action.plan.before ? recordChange(state, { ...state, ...action.plan.changes }, null) : state;
    }
    case 'undo':
    case 'redo': {
      const replay = action.type === 'undo' ? undoHistory : redoHistory;
      const result = replay(state, getSnapshot(state), MaxHistory);
      if (!result) {
        return state;
      }
      const { document, ...history } = result;
      return { ...document, ...history };
    }
    case 'select-layer': {
      return state.selected === action.index && !state.range
        ? state
        : { ...state, selected: action.index, range: undefined, lastEdit: null };
    }
    case 'select-range': {
      if (!validSelection(state.config, action.range)) {
        return state;
      }
      return { ...state, selected: action.range.start, range: action.range, lastEdit: null };
    }
    case 'set-guides': {
      const guides = action.guides.length ? action.guides : undefined;
      return recordChange(state, { ...state, guides }, null);
    }
    case 'hover-layer':
      return { ...state, hoveredRange: action.range };
    case 'toggle-lock': {
      const indices = action.range ? rangeIndices(action.range) : [action.index];
      const unlock = indices.every((i) => isLocked(state, i));
      const locked = new Set(state.locked);
      for (const i of indices) {
        const layer = state.initialLayers[i];
        if (!layer) {
          continue;
        }
        if (unlock) {
          locked.delete(layer);
        } else {
          locked.add(layer);
        }
      }
      return recordChange(state, { ...state, locked: locked.size ? locked : undefined }, null);
    }
    case 'reset-variant': {
      const { config, design } = state;
      if (design === 'default') {
        return state;
      }
      const id = state.variantId;
      const variant = id && config.variants?.[id];
      if (variant && id) {
        const project = projectConfig(config);
        const variants = {
          ...project.variants,
          [id]:
            variant.type === 'monochrome'
              ? { name: variant.name, type: variant.type, monoLayers: [] }
              : { name: variant.name, design: inheritedDesign(project) },
        };
        const reset = {
          ...state,
          config: { ...project, variants },
          groupVisibility: { ...state.groupVisibility, [id]: undefined },
        };
        return recordChange(state, activateVariant(reset, id), null);
      }
      return state;
    }
    case 'duplicate-drag': {
      if (rangeIndices(action.range).some((i) => isLocked(state, i))) {
        return state;
      }
      const copy = editRange(
        state,
        { type: 'edit-range', range: action.range, command: 'duplicate' },
        applyTrackedEdit,
      );
      if (getLayers(copy).length === getLayers(state).length) {
        return state;
      }
      let next = copy;
      for (const [offset, source] of rangeIndices(action.range).entries()) {
        const layout = action.layouts.get(source);
        if (layout) {
          next = applyTrackedEdit(next, {
            type: 'update-layout',
            index: (copy.selected ?? action.range.start) + offset,
            layout,
          });
        }
      }
      return recordChange(state, next, null);
    }
    case 'move-range':
    case 'edit-range':
    case 'rename-group':
    case 'transform-range': {
      return recordRange(state, action);
    }
    case 'duplicate-layer':
    case 'delete-layer':
    case 'move-layer': {
      const command =
        action.type === 'duplicate-layer'
          ? 'duplicate'
          : action.type === 'delete-layer'
            ? 'delete'
            : action.offset === -1
              ? 'raise'
              : 'lower';
      return recordRange(state, { type: 'edit-range', range: { start: action.index, count: 1 }, command });
    }
    case 'style-range': {
      return recordStyle(state, action);
    }
    case 'commit-history': {
      return state.lastEdit === null ? state : { ...state, lastEdit: null };
    }
    default: {
      return recordEdit(state, action);
    }
  }
}

export function isLocked(state: StudioState, index: number) {
  const layer = state.initialLayers[index];
  return !!layer && state.locked?.has(layer) === true;
}

function recordRange(
  state: StudioState,
  action: Exclude<GroupAction, { type: 'select-range' | 'toggle-lock' | 'hover-layer' }>,
): Plan {
  if (
    action.type === 'edit-range' &&
    action.command !== 'visibility' &&
    rangeIndices(action.range).some((i) => isLocked(state, i))
  ) {
    return state;
  }
  if (action.type === 'transform-range' && [...action.layouts.keys()].some((i) => isLocked(state, i))) {
    return state;
  }
  return withHistory(state, editRange(state, action, applyTrackedEdit), null);
}

function applyTrackedEdit(previous: StudioState, action: EditAction): StudioState {
  const state = forkBackgroundBindings(previous, action);
  const mono = state.design === 'mono' ? editMono(state, action) : undefined;
  const editingDark = !mono && darkEdit(state, action);
  const direct =
    action.type === 'set-color' ||
    action.type === 'set-stroke-width' ||
    action.type === 'inherit-property' ||
    action.type === 'override-property' ||
    action.type === 'inherit-background';
  const active = editingDark && !direct ? { ...state, config: getDesignConfig(state.config, 'dark') } : state;
  const edit = mono ?? applyEdit(active, action);
  const next =
    editingDark && !direct && edit !== active
      ? {
          ...edit,
          config: {
            ...state.config,
            dark: {
              ...state.config.dark,
              recipe: edit.config.recipe,
              assets: edit.config.assets,
              fallback: edit.config.fallback,
            },
          },
        }
      : edit === active
        ? state
        : edit;
  if (next === state) {
    return state;
  }
  const edited =
    mono ?? syncDark(state, trackBindings(state, syncMono(state, next, action), action), action, editingDark);
  return syncVariants(state, edited, action);
}

function retarget(edit: StyleEdit, { layer, field, svg }: StyleTarget): StyleEdit {
  switch (edit.type) {
    case 'set-color':
      return { ...edit, target: { ...edit.target, layer, index: field ?? edit.target.index }, svg };
    case 'set-stroke-width':
      return { ...edit, layer, index: field ?? edit.index, svg: svg ?? edit.svg };
    case 'inherit-property':
    case 'reset-property':
    case 'override-property':
      return { ...edit, index: layer, property: field === undefined ? edit.property : 'svg.' + field };
    default:
      return { ...edit, index: layer };
  }
}

/** A group gesture is one undo step, including every color link and design override it changes. */
function recordStyle(state: StudioState, { targets, edit }: RangeStyle): Plan {
  const range = state.range;
  if (
    !range ||
    state.design === 'mono' ||
    !targets.length ||
    targets.some((t) => !contains(range, t.layer) || isLocked(state, t.layer))
  ) {
    return state;
  }
  let next = state;
  for (const target of targets) {
    next = applyTrackedEdit(next, retarget(edit, target));
  }
  if (edit.type === 'update-glass' || edit.type === 'set-glass-effect') {
    const group = matchingGroup(state.config, range);
    if (group && !group.sharedGlass) {
      const layerGroups = state.config.layerGroups?.map((item) =>
        item === group ? { ...item, sharedGlass: true } : item,
      );
      next = { ...next, config: { ...next.config, layerGroups } };
    }
  }
  const key = getMergeKey(edit);
  return recordChange(state, next, key && 'group:' + key);
}

function recordEdit(state: StudioState, action: EditAction): Plan {
  if (
    action.type !== 'update-variable' &&
    action.type !== 'delete-variable' &&
    action.type !== 'toggle-layer-visibility'
  ) {
    const index =
      action.type === 'set-color'
        ? action.target.layer
        : action.type === 'set-stroke-width'
          ? action.layer
          : 'index' in action
            ? action.index
            : undefined;
    if (index !== undefined && isLocked(state, index)) {
      return state;
    }
  }
  return recordChange(state, applyTrackedEdit(state, action), getMergeKey(action));
}

function recordChange(state: StudioState, next: StudioState, mergeKey: string | null): Plan {
  if (next === state) {
    return state;
  }
  if (
    next.config !== state.config &&
    (state.files !== next.files ||
      next.config.recipe.layers?.length !== state.config.recipe.layers?.length ||
      next.config.assetSources !== state.config.assetSources ||
      next.config.assets !== state.config.assets)
  ) {
    next = { ...next, config: rememberAssets(next.config) };
  }
  return withHistory(state, next, mergeKey);
}

/** Records `next` as one undo step after `state`, or joins the open step when `mergeKey` repeats its key. */
function withHistory(state: StudioState, next: StudioState, mergeKey: string | null): Plan {
  if (next === state) {
    return state;
  }
  return { document: next, mergeKey };
}

export function canUndo(state: StudioState): boolean {
  return state.past.length > 0;
}

export function canRedo(state: StudioState): boolean {
  return state.future.length > 0;
}

export type EditAction = Exclude<
  StudioAction,
  EditorAction | GroupAction | RangeStyle | { readonly type: 'undo' | 'redo' | 'select-layer' | 'commit-history' }
>;

export function hasMono(config: IconConfigV1) {
  return config.androidThemed === 'logo' || config.androidThemed === 'asset';
}

export function getVariantConfig(config: IconConfigV1, id = 'default'): IconConfigV1 {
  const variant = config.variants?.[id];
  if (variant?.type === 'monochrome') {
    return getDesignConfig({ ...config, monoLayers: variant.monoLayers ?? [] }, 'mono');
  }
  return getDesignConfig({ ...config, dark: variant?.design }, variant?.design ? 'dark' : 'default');
}

/** Builds the canvas input for one design. The export still uses the full project. */
export function getDesignConfig(config: IconConfigV1, design: Design): IconConfigV1 {
  const { recipe, assets } = (design === 'dark' ? config.dark : undefined) ?? config;
  return {
    schemaVersion: 1,
    fallback: design === 'dark' ? config.dark?.fallback : config.fallback,
    layerGroups: config.layerGroups,
    recipe: design === 'mono' ? monoRecipe(config) : recipe,
    assets,
    androidThemed: 'off',
  };
}

function getFirstLayerIndex(config: Pick<IconConfigV1, 'recipe'>) {
  return config.recipe.layers?.length ? 0 : null;
}

function applyEdit(state: StudioState, action: EditAction): StudioState {
  switch (action.type) {
    case 'reset-property': {
      const initial = state.initialLayers[action.index];
      if (!initial || state.design === 'dark') {
        return state;
      }
      return updateLayer(state, action.index, (layer) =>
        materialize(layer, initial, new Set([action.property]), state),
      );
    }
    case 'inherit-background':
    case 'override-property':
    case 'inherit-property': {
      return { ...state };
    }
    case 'set-color':
    case 'set-stroke-width':
    case 'add-variable':
    case 'update-variable':
    case 'delete-variable': {
      return editColors(state, action);
    }
    case 'load-preset': {
      return { ...state, hoveredRange: undefined, ...createSnapshot(action.preset) };
    }
    case 'rename': {
      return updateRecipe(state, (recipe) => ({ ...recipe, name: action.name }));
    }
    case 'replace-image': {
      const layer = getLayers(state)[action.index];
      if (!layer) {
        return state;
      }
      // Replace keeps one layer and its overrides. Multi-shape replacements stay intact.
      const content = action.file.content;
      const part = typeof content === 'string' ? importSvgLayers(content, 1)?.layers[0] : undefined;
      const { files, path } = part?.shape ? { files: state.files, path: part.svg } : addFile(state.files, action.file);
      const artwork = part?.shape ? { shape: part.shape } : { source: path };
      const replace = (image: ImageLayerSpec) => ({ ...image, src: path, artwork, visible: true });
      if (layer.type !== 'group') {
        const initial = state.initialLayers[action.index];
        const initialLayers =
          state.design !== 'dark' && isImageLayer(initial)
            ? state.initialLayers.with(action.index, { ...initial, src: path, artwork })
            : state.initialLayers;
        return updateImageLayer({ ...state, files, initialLayers }, action.index, replace);
      }
      const child = action.childIndex;
      if (child === undefined || !layer.layers?.[child]) {
        return state;
      }
      const layers = layer.layers.with(child, replace(layer.layers[child]));
      return updateLayer({ ...state, files }, action.index, (group) => ({ ...group, visible: true, layers }));
    }
    case 'add-layer': {
      if ('source' in action) {
        return addImageLayer(state, action.name, action.source, {}, undefined, action.part);
      }
      return addImageLayer(state, action.name, action.file, {}, action.shape);
    }
    case 'duplicate-layer': {
      const layers = getLayers(state);
      const source = layers[action.index];
      if (!source) {
        return state;
      }
      const copy = duplicateLayer(source, layers);
      return withLayers(state, layers.toSpliced(action.index, 0, copy), action.index);
    }
    case 'delete-layer': {
      return deleteLayer(state, action.index);
    }
    case 'move-layer': {
      const layers = getLayers(state);
      const layer = layers[action.index];
      const destination = action.index + action.offset * (action.distance ?? 1);
      if (!layer || destination < 0 || destination >= layers.length) {
        return state;
      }
      const original = state.initialLayers[action.index] ?? layer;
      const initialLayers = state.initialLayers.toSpliced(action.index, 1).toSpliced(destination, 0, original);
      return withLayers(
        { ...state, initialLayers },
        layers.toSpliced(action.index, 1).toSpliced(destination, 0, layer),
        destination,
      );
    }
    case 'toggle-layer-visibility': {
      return updateLayer(state, action.index, (layer) => ({ ...layer, visible: layer.visible === false }));
    }
    case 'rename-layer': {
      const layers = getLayers(state);
      const layer = layers[action.index];
      const name = action.name.trim();
      if (!layer || !name || name.length > 100 || name === layer.name || collectLayerNames(layers).has(name)) {
        return state;
      }
      return renameReferences(
        updateLayer(state, action.index, (previous) => ({ ...previous, name })),
        layer.name,
        name,
      );
    }
    case 'edit-shape': {
      const layer = getLayers(state)[action.index];
      if (state.design !== 'default' || !isImageLayer(layer)) {
        return state;
      }
      const shape = readEditableShape(layer, state.files);
      if (!shape) {
        return state;
      }
      const edited = writeShape(layer, changeShape(shape, action.change), state.files);
      return edited && edited.src !== layer.src ? updateImageLayer(state, action.index, () => edited) : state;
    }
    case 'edit-path': {
      const layer = getLayers(state)[action.index];
      if (state.design !== 'default' || !layer || layer.type === 'group') {
        return state;
      }
      const edited = editPathLayer(layer, action.d, state.files);
      return edited && edited.src !== layer.src ? updateImageLayer(state, action.index, () => edited) : state;
    }
    case 'update-layer': {
      return renameReferences(
        updateImageLayer(state, action.index, (layer) => ({ ...layer, ...action.patch })),
        getLayers(state)[action.index]?.name,
        action.patch.name,
      );
    }
    case 'update-layout': {
      return updateImageLayer(state, action.index, (layer) => ({
        ...layer,
        layout: { ...layer.layout, ...action.layout },
      }));
    }
    case 'update-glass': {
      return updateImageLayer(state, action.index, (layer) => ({
        ...layer,
        liquidGlass: {
          ...layer.liquidGlass,
          ...action.glass,
          ...(action.glass.blur && { blur: { ...layer.liquidGlass?.blur, ...action.glass.blur } }),
          ...(action.glass.translucency && {
            translucency: { ...layer.liquidGlass?.translucency, ...action.glass.translucency },
          }),
          ...(action.glass.shadow && { shadow: { ...layer.liquidGlass?.shadow, ...action.glass.shadow } }),
        },
      }));
    }
    case 'set-glass-effect': {
      return updateImageLayer(state, action.index, (layer) => ({
        ...layer,
        liquidGlass: {
          ...layer.liquidGlass,
          effects: { ...layer.liquidGlass?.effects, [action.key]: action.value },
        },
      }));
    }
    case 'reset-glass-effects': {
      return updateImageLayer(state, action.index, (layer) => ({
        ...layer,
        liquidGlass: { ...layer.liquidGlass, effects: undefined },
      }));
    }
    case 'reset-fallback':
    case 'set-background': {
      if (action.type === 'reset-fallback' || action.fallback) {
        const updated = updateAssets(state, { fallback: undefined });
        return {
          ...updated,
          config: { ...updated.config, fallback: action.type === 'reset-fallback' ? undefined : action.background },
        };
      }
      const withBackground = updateRecipe(state, (recipe) => ({ ...recipe, background: action.background }));
      return updateAssets(withBackground, { background: undefined });
    }
    case 'set-asset': {
      const { files, path } = addFile(state.files, action.file);
      return updateAssets({ ...state, files }, { [action.asset]: path });
    }
    case 'clear-asset': {
      return updateAssets(state, { [action.asset]: undefined });
    }
    case 'set-foreground-layer': {
      return updateAssets(state, { foregroundLayer: action.name ?? undefined });
    }
    case 'update-target': {
      const { target, patch } = action;
      return updateTarget(state, target, (override) => ({ ...override, ...patch }));
    }
    case 'reset-target': {
      return updateTarget(setOutputPath(state, action.target), action.target, () => undefined);
    }
    case 'import': {
      return importFiles(state, action.recipe, action.files);
    }
  }
}

/**
 * Edits that arrive as a continuous stream (typing, slider drags, color pickers) share a key per field, so the
 * stream is one undo step. Discrete edits return `null`. Layout from the inspector sets one field per slider;
 * canvas moves, nudges and handle scaling set `x` and `y` together and stay separate steps.
 */
function getMergeKey(action: EditAction): string | null {
  switch (action.type) {
    case 'set-color': {
      return action.variable === undefined ? JSON.stringify(action.target) : null;
    }
    case 'edit-shape':
      return typeof action.change.value === 'number' || action.change.property === 'stroke-dasharray'
        ? `shape:${action.index}:${action.change.property}`
        : null;
    case 'set-stroke-width': {
      return `width:${action.layer}:${action.index}`;
    }
    case 'update-variable': {
      return action.color ? `color:${action.index}` : null;
    }
    case 'rename': {
      return action.type;
    }
    case 'set-background': {
      return action.stopSources ? 'background-gradient' : 'background:' + action.design;
    }
    case 'update-layer': {
      if (action.stopSources) {
        return 'gradient:' + action.index;
      }
      // Each fill choice is a discrete edit, even if the user immediately switches back.
      if ('fill' in action.patch) {
        return null;
      }
      return `${action.type}:${action.index}:${Object.keys(action.patch).join(',')}`;
    }
    case 'update-layout': {
      const keys = Object.keys(action.layout);
      if ('rotation' in action.layout) {
        return 'rotation:' + action.index;
      }
      return keys.length === 1 ? `${action.type}:${action.index}:${keys.join(',')}` : null;
    }
    case 'update-glass': {
      return `${action.type}:${action.index}:${Object.keys(action.glass).join(',')}`;
    }
    case 'set-glass-effect': {
      return `${action.type}:${action.index}:${action.key}`;
    }
    case 'update-target': {
      return `${action.type}:${action.target}:${Object.keys(action.patch).join(',')}`;
    }
    default: {
      return null;
    }
  }
}

function studioConfig(config: IconConfigV1): IconConfigV1 {
  const layers = config.recipe.layers?.map((layer, i) => {
    if (layer.id) {
      return layer;
    }
    const id = 'layer-' + (i + 1);
    if (layer.type === 'group') {
      return { ...layer, id };
    }
    return { ...layer, id, artwork: layer.artwork ?? (layer.src ? { source: layer.src } : undefined) };
  });
  return {
    ...normalizeVariantIds(config),
    recipe: { ...config.recipe, layers },
    androidThemed: config.androidThemed ?? (config.assets?.monochrome ? 'asset' : 'off'),
  };
}

function createSnapshot(preset: Preset): StudioSnapshot {
  const config = rememberAssets(studioConfig(preset.config));
  return {
    config,
    initialLayers: config.recipe.layers ?? [],
    locked: undefined,
    guides: undefined,
    groupVisibility: undefined,
    files: new Map(Object.entries(preset.files)),
    format: preset.format,
    presetId: preset.id,
    selected: getFirstLayerIndex(preset.config),
    range: undefined,
    design: 'default',
    variantId: 'default',
  };
}

export function getSnapshot(state: StudioState): StudioSnapshot {
  return {
    config: state.config,
    initialLayers: state.initialLayers,
    locked: state.locked,
    guides: state.guides,
    groupVisibility: state.groupVisibility,
    files: state.files,
    format: state.format,
    presetId: state.presetId,
    selected: state.selected,
    range: state.range,
    design: state.design,
    variantId: state.variantId,
  };
}

export function getLayers(state: StudioState): ReadonlyArray<LayerSpec> {
  return state.config.recipe.layers ?? [];
}

export function isImageLayer(layer: LayerSpec | undefined): layer is ImageLayerSpec {
  return layer !== undefined && layer.type !== 'group';
}

/** Omit editor metadata and the working copy of the active variant from worker messages. */
export function renderConfigText(input: IconConfigV1) {
  const config = projectConfig(input);
  const variants =
    config.variants &&
    Object.fromEntries(
      Object.entries(config.variants).map(([id, variant]) => {
        const design = variant.design;
        return [
          id,
          {
            ...variant,
            bindings: undefined,
            design: design && { ...design, recipe: stripArtwork(design.recipe), overrides: undefined },
          },
        ];
      }),
    );
  return JSON.stringify({
    ...config,
    assetSources: undefined,
    documentSchema: undefined,
    recipe: stripArtwork(config.recipe),
    variants: variants ?? {},
    dark: undefined,
    monoLayers: undefined,
  });
}

/** The recipe as the engine reads it: wrapper JSON with file paths, resolved against `state.files`. */
export function getRecipeText(state: StudioState): string {
  return renderConfigText(state.config);
}

/**
 * A self-contained `icon.json`: every file path is replaced by inline SVG markup or a raster data URL, so the
 * document needs no companion files. `native` keeps only the Liquid Composer recipe.
 */
export function exportRecipeDocument(state: Pick<StudioState, 'config' | 'files'>, format: 'wrapper'): IconDocument;
export function exportRecipeDocument(state: Pick<StudioState, 'config' | 'files'>, format: 'native'): NativeRecipe;
export function exportRecipeDocument(
  state: Pick<StudioState, 'config' | 'files'>,
  format: ExportFormat,
): IconDocument | NativeRecipe;
export function exportRecipeDocument(
  state: Pick<StudioState, 'config' | 'files'>,
  format: ExportFormat,
): IconDocument | NativeRecipe {
  const inline = (src: string) => inlineFile(state.files, src);
  if (format === 'wrapper') {
    return writeDocument(projectConfig(state.config), inline);
  }
  return stripArtwork(state.config.recipe, inline);
}

/** Serialize a portable recipe with the artwork included. */
export function serializeRecipe(state: StudioState, format: ExportFormat): string {
  return JSON.stringify(exportRecipeDocument(state, format), null, 2) + '\n';
}

export function getUniqueName(base: string, layers: ReadonlyArray<LayerSpec>): string {
  return allocateUniqueName(base, collectLayerNames(layers));
}

/** Normalizes relative asset paths the same way `resolveRecipeFromMemory` does (forward slashes, no `./`). */
export function normalizeRelativePath(filePath: string): string {
  const segments: Array<string> = [];
  for (const segment of filePath.replaceAll('\\', '/').split('/')) {
    if (segment === '..' && segments.length > 0 && segments.at(-1) !== '..') {
      segments.pop();
    } else if (segment === '..') {
      segments.push('..');
    } else if (segment !== '' && segment !== '.') {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

export function getFileExtension(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot === -1 ? '' : path.slice(dot + 1).toLowerCase();
}

export function isImagePath(path: string): boolean {
  return ImageExtensions.has(getFileExtension(path));
}

// ── Transitions ──

function updateRecipe(state: StudioState, update: (recipe: NativeRecipe) => NativeRecipe): StudioState {
  return { ...state, config: { ...state.config, recipe: update(state.config.recipe) } };
}

function withLayers(state: StudioState, layers: ReadonlyArray<LayerSpec>, selected: number | null): StudioState {
  const previous = getLayers(state);
  const initialLayers =
    previous.length !== layers.length
      ? layers.map((layer) => state.initialLayers[previous.indexOf(layer)] ?? layer)
      : state.initialLayers;
  return { ...updateRecipe(state, (recipe) => ({ ...recipe, layers })), initialLayers, selected };
}

function updateLayer(state: StudioState, index: number, update: (layer: LayerSpec) => LayerSpec): StudioState {
  const layers = getLayers(state);
  const layer = layers[index];
  if (!layer) {
    return state;
  }
  return withLayers(state, layers.with(index, update(layer)), state.selected);
}

function updateImageLayer(
  state: StudioState,
  index: number,
  update: (layer: ImageLayerSpec) => ImageLayerSpec,
): StudioState {
  return updateLayer(state, index, (layer) => (layer.type === 'group' ? layer : update(layer)));
}

function updateAssets(state: StudioState, patch: Partial<NonNullable<IconConfigV1['assets']>>): StudioState {
  return { ...state, config: { ...state.config, assets: { ...state.config.assets, ...patch } } };
}

/** A blank path restores the compiler's default. A full reset leaves custom exports and the build root alone. */
function setOutputPath(state: StudioState, target?: OutputLocation, draft = ''): StudioState {
  const path = target && normalizeOutputPath(target, draft);
  if (target === 'root') {
    const { dir, ...other } = state.config.output ?? {};
    if (path === undefined || (dir ?? '') === path) {
      return state;
    }
    const output = path ? { ...other, dir: path } : Object.keys(other).length ? other : undefined;
    return { ...state, config: { ...state.config, output } };
  }
  const { targets: current, ...other } = state.config.output ?? {};
  if (target ? path === undefined || (current?.[target] ?? '') === path : !current) {
    return state;
  }
  const targets = target ? { ...current } : {};
  if (target && path) {
    targets[target] = path;
  } else if (target) {
    delete targets[target];
  }
  const output = Object.keys(targets).length ? { ...other, targets } : Object.keys(other).length ? other : undefined;
  return { ...state, config: { ...state.config, output } };
}

function updateTarget(
  state: StudioState,
  target: TargetName,
  update: (override: TargetOverride) => TargetOverride | undefined,
): StudioState {
  const targets = state.config.targets;
  return {
    ...state,
    config: { ...state.config, targets: { ...targets, [target]: update(targets?.[target] ?? {}) } },
  };
}

function addImageLayer(
  state: StudioState,
  name: string,
  file: ImportedFile | string,
  settings: Pick<ImageLayerSpec, 'layout' | 'liquidGlass'> = {},
  shape?: Shape,
  part?: { id: string; svg: string },
): StudioState {
  const { files, path } = typeof file === 'string' ? { files: state.files, path: file } : addFile(state.files, file);
  const layers = getLayers(state);
  const layer: ImageLayerSpec = {
    id: crypto.randomUUID(),
    name: getUniqueName(name, layers),
    src: part?.svg ?? path,
    artwork: shape ? { shape } : { source: path, element: part?.id },
    ...settings,
  };
  const layerGroups = state.config.layerGroups?.map((group) => ({ ...group, start: group.start + 1 }));
  return withLayers(
    { ...state, files, range: undefined, config: { ...state.config, layerGroups } },
    [layer, ...layers],
    0,
  );
}

export function collectLayerNames(layers: ReadonlyArray<LayerSpec>): Set<string> {
  const taken = new Set<string>();
  for (const layer of layers) {
    if (layer.name !== undefined) {
      taken.add(layer.name.trim());
    }
    if (layer.type === 'group') {
      for (const child of layer.layers ?? []) {
        if (child.name !== undefined) {
          taken.add(child.name.trim());
        }
      }
    }
  }
  return taken;
}

export function allocateUniqueName(base: string, taken: Set<string>): string {
  const trimmed = base.trim().slice(0, 100) || 'Layer';
  if (!taken.has(trimmed)) {
    taken.add(trimmed);
    return trimmed;
  }
  let suffix = 2;
  while (taken.has(`${trimmed.slice(0, 95)} ${suffix}`)) {
    suffix++;
  }
  const name = `${trimmed.slice(0, 95)} ${suffix}`;
  taken.add(name);
  return name;
}

function duplicateLayer(source: LayerSpec, layers: ReadonlyArray<LayerSpec>): LayerSpec {
  const taken = collectLayerNames(layers);
  const name = allocateUniqueName(`${source.name?.trim() || 'Layer'} Copy`, taken);
  if (source.type !== 'group') {
    return { ...source, id: crypto.randomUUID(), name };
  }
  return {
    ...source,
    id: crypto.randomUUID(),
    name,
    ...(source.layers && {
      layers: source.layers.map((child) => ({
        ...child,
        id: crypto.randomUUID(),
        name: allocateUniqueName(`${child.name?.trim() || 'Layer'} Copy`, taken),
      })),
    }),
  };
}

/** Removes a layer (and any group children) and drops every reference to their names. */
function deleteLayer(state: StudioState, index: number): StudioState {
  const layers = getLayers(state);
  const layer = layers[index];
  if (!layer) {
    return state;
  }
  const remaining = layers.toSpliced(index, 1);
  const selected = remaining.length === 0 ? null : Math.min(index, remaining.length - 1);
  const removedNames = [layer.name, ...(layer.type === 'group' ? (layer.layers ?? []).map((child) => child.name) : [])];
  return removedNames.reduce(
    (current, name) => renameReferences(current, name, null),
    withLayers(state, remaining, selected),
  );
}

/** Points `assets.foregroundLayer` and target `layerOverrides` from `from` to `to`, or drops them when `to` is null. */
function renameReferences(state: StudioState, from: string | undefined, to: string | null | undefined): StudioState {
  if (from === undefined || to === undefined) {
    return state;
  }
  const fromTrimmed = from.trim();
  if (fromTrimmed === '' || (to !== null && fromTrimmed === to.trim())) {
    return state;
  }
  const { assets, targets } = state.config;
  const foregroundLayer = assets?.foregroundLayer?.trim() === fromTrimmed ? (to ?? undefined) : assets?.foregroundLayer;
  const renamedTargets =
    targets &&
    Object.fromEntries(
      Object.entries(targets).map(([target, override]) => {
        const overrides = override?.layerOverrides;
        if (!overrides || !Object.keys(overrides).some((name) => name.trim() === fromTrimmed)) {
          return [target, override];
        }
        let emitted = false;
        const layerOverrides = Object.fromEntries(
          Object.entries(overrides).flatMap(([name, value]) => {
            if (name.trim() !== fromTrimmed) {
              return [[name, value]];
            }
            if (to === null || emitted) {
              return [];
            }
            emitted = true;
            return [[to, value]];
          }),
        );
        return [target, { ...override, layerOverrides }];
      }),
    );
  return {
    ...state,
    config: {
      ...state.config,
      ...(assets && { assets: { ...assets, foregroundLayer } }),
      ...(renamedTargets && { targets: renamedTargets }),
    },
  };
}

function importFiles(
  state: StudioState,
  recipe: { readonly config: IconConfigV1; readonly format: 'wrapped' | 'native' } | null,
  imported: ReadonlyArray<ImportedFile>,
): StudioState {
  if (recipe) {
    const files = new Map<string, FileContent>();
    for (const [key, value] of state.files) {
      files.set(normalizeRelativePath(key), value);
    }
    for (const file of imported) {
      files.set(normalizeRelativePath(file.path), file.content);
    }
    const config = studioConfig(recipe.config);
    const hasLayers = (config.recipe.layers?.length ?? 0) > 0;
    return {
      ...state,
      config,
      design: 'default',
      variantId: 'default',
      files,
      initialLayers: config.recipe.layers ?? [],
      locked: undefined,
      guides: undefined,
      groupVisibility: undefined,
      format: recipe.format,
      presetId: null,
      selected: hasLayers ? 0 : null,
      range: config.layerGroups?.find((group) => group.start === 0),
    };
  }
  const images = imported.filter((file) => isImagePath(file.path));
  let next = state;
  let remaining = MaxLayers - listLayerEntries(state.config.recipe).length - images.length;
  const settings = { layout: { scale: 72 }, liquidGlass: { enabled: false } };
  for (const file of images.toReversed()) {
    const name = getLayerName(file.path);
    const split = typeof file.content === 'string' ? importSvgLayers(file.content, remaining + 1) : undefined;
    if (!split || (split.layers.length === 1 && !split.layers[0]?.shape)) {
      next = addImageLayer(next, name, file, settings);
      continue;
    }
    remaining -= split.layers.length - 1;
    const taken = collectLayerNames(getLayers(next));
    const shapes = split.layers.map((part) => ({
      ...settings,
      id: crypto.randomUUID(),
      name: allocateUniqueName(split.layers.length === 1 ? name : part.name, taken),
      src: part.svg,
      artwork: part.shape ? { shape: part.shape } : { source: part.svg },
    }));
    const groups = next.config.layerGroups ?? [];
    const added = [];
    if (shapes.length > 1) {
      added.push({ id: crypto.randomUUID(), name: groupName(groups, name), start: 0, count: shapes.length });
      for (const folder of split.groups) {
        added.push({ ...folder, id: crypto.randomUUID(), name: groupName([...groups, ...added], folder.name) });
      }
    }
    const layerGroups = [...added, ...groups.map((item) => ({ ...item, start: item.start + shapes.length }))];
    next = withLayers(
      {
        ...next,
        range: added[0],
        config: { ...next.config, layerGroups: layerGroups.length ? layerGroups : undefined },
      },
      [...shapes, ...getLayers(next)],
      0,
    );
  }
  if (images.length === 1 && getLayers(state).length === 0 && !next.range) {
    return updateAssets(next, { foregroundLayer: getLayers(next)[0]?.name });
  }
  return next;
}

/** Adds `file`, renaming it when another file already holds its path with different content. */
function addFile(files: ReadonlyMap<string, FileContent>, file: ImportedFile) {
  const dot = file.path.lastIndexOf('.');
  const stem = dot === -1 ? file.path : file.path.slice(0, dot);
  const extension = dot === -1 ? '' : file.path.slice(dot);
  const candidates = [
    file.path,
    ...Array.from({ length: files.size + 1 }, (_, index) => `${stem}-${index + 2}${extension}`),
  ];
  const path =
    candidates.find((candidate) => {
      const existing = files.get(candidate);
      return existing === undefined || isSameContent(existing, file.content);
    }) ?? file.path;
  return { files: new Map(files).set(path, file.content), path };
}

function isSameContent(a: FileContent, b: FileContent) {
  if (typeof a === 'string' || typeof b === 'string') {
    return a === b;
  }
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

export function inlineFile(files: ReadonlyMap<string, FileContent>, src: string): string {
  const content = lookupFile(files, src);
  if (content === undefined) {
    return src;
  }
  if (typeof content === 'string') {
    return content;
  }
  const mimeType = RasterMimeTypes.get(getFileExtension(src)) ?? 'application/octet-stream';
  return `data:${mimeType};base64,${encodeBase64(content)}`;
}

/** The file `src` names, matched exactly or by its normalized relative path. */
export function lookupFile(files: ReadonlyMap<string, FileContent>, src: string): FileContent | undefined {
  const direct = files.get(src);
  if (direct !== undefined) {
    return direct;
  }
  const normalized = normalizeRelativePath(src);
  const normalizedHit = files.get(normalized);
  if (normalizedHit !== undefined) {
    return normalizedHit;
  }
  for (const [key, value] of files) {
    if (normalizeRelativePath(key) === normalized) {
      return value;
    }
  }
  return undefined;
}

function getLayerName(path: string) {
  const file = path.slice(path.lastIndexOf('/') + 1);
  const dot = file.lastIndexOf('.');
  const stem = dot === -1 ? file : file.slice(0, dot);
  const words = stem.replaceAll(/[-_]+/g, ' ').trim().slice(0, 100);
  return words === '' ? 'Layer' : words.charAt(0).toUpperCase() + words.slice(1);
}
