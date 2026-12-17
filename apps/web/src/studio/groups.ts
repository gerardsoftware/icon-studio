import { listLayerEntries, MaxLayers } from '@icon-studio/core/browser';
import type { IconConfigV1, LayoutSpec } from '@icon-studio/core/browser';
import { darkOverrides } from '#studio/dark';
import { monoOverrides, monoRecipe } from '#studio/mono';
import type { EditAction, StudioState } from '#studio/state';

export type LayerGroup = NonNullable<IconConfigV1['layerGroups']>[number];
/** Only non-contiguous selections need explicit indices. Saved folders are always contiguous. */
export type LayerRange = Pick<LayerGroup, 'start' | 'count'> & { readonly indices?: ReadonlyArray<number> };
export type RangeCommand = 'group' | 'ungroup' | 'duplicate' | 'delete' | 'visibility' | 'raise' | 'lower';
export type DropPlacement = 'before' | 'inside' | 'after';
export type GroupAction =
  | { readonly type: 'select-range'; readonly range: LayerRange }
  | { readonly type: 'toggle-lock'; readonly index: number; readonly range?: LayerRange }
  | { readonly type: 'hover-layer'; readonly range?: LayerRange }
  | { readonly type: 'edit-range'; readonly range: LayerRange; readonly command: RangeCommand }
  | {
      readonly type: 'move-range';
      readonly range: LayerRange;
      readonly target: LayerRange;
      readonly placement: DropPlacement;
    }
  | { readonly type: 'rename-group'; readonly start: number; readonly count?: number; readonly name: string }
  | { readonly type: 'transform-range'; readonly layouts: ReadonlyMap<number, Partial<LayoutSpec>> };

type Apply = (state: StudioState, action: EditAction) => StudioState;

export function rangeIndices(range: LayerRange) {
  return range.indices ?? Array.from({ length: range.count }, (_, i) => range.start + i);
}

export function selectionRange(indices: ReadonlyArray<number>): LayerRange | undefined {
  const sorted = [...new Set(indices)].sort((a, b) => a - b);
  const start = sorted[0];
  if (start === undefined) {
    return;
  }
  const count = sorted.length;
  return sorted.at(-1) === start + count - 1 ? { start, count } : { start, count, indices: sorted };
}

export function toggleSelection(selected: number | null, range: LayerRange | undefined, target: LayerRange) {
  const current = new Set(range ? rangeIndices(range) : selected === null ? [] : [selected]);
  const clicked = rangeIndices(target);
  const remove = clicked.every((index) => current.has(index));
  for (const index of clicked) {
    if (remove) {
      current.delete(index);
    } else {
      current.add(index);
    }
  }
  return selectionRange([...current]);
}

export function contains(range: LayerRange, index: number) {
  return range.indices?.includes(index) ?? (index >= range.start && index < range.start + range.count);
}

function includesRange(parent: LayerRange, child: LayerRange) {
  return rangeIndices(child).every((index) => contains(parent, index));
}

function groupOrder(a: LayerGroup, b: LayerGroup) {
  return a.start - b.start || b.count - a.count;
}

export function groupsAt(config: IconConfigV1, index: number) {
  return (config.layerGroups ?? []).filter((group) => contains(group, index)).sort(groupOrder);
}

export function groupAt(config: IconConfigV1, index: number) {
  return groupsAt(config, index).at(-1);
}

export function matchingGroup(config: IconConfigV1, range: LayerRange) {
  return range.indices
    ? undefined
    : config.layerGroups?.find((group) => group.start === range.start && group.count === range.count);
}

export function validSelection(config: IconConfigV1, range: LayerRange) {
  return range.count > 0 && rangeIndices(range).every((index) => config.recipe.layers?.[index]);
}

export function canGroup(config: IconConfigV1, range: LayerRange) {
  return (
    range.count >= 2 &&
    validSelection(config, range) &&
    !matchingGroup(config, range) &&
    rangeIndices(range).every((index) => config.recipe.layers?.[index]?.type !== 'group')
  );
}

export function rangeVisible(config: IconConfigV1, range: LayerRange) {
  return rangeIndices(range).some((index) => config.recipe.layers?.[index]?.visible !== false);
}

export function parentOf(config: IconConfigV1, range: LayerRange) {
  return groupsAt(config, range.start).findLast((group) => group.count > range.count && includesRange(group, range));
}

function sibling(config: IconConfigV1, index: number, parent?: LayerGroup): LayerRange {
  return groupsAt(config, index).find((group) => !parent || group.count < parent.count) ?? { start: index, count: 1 };
}

function adjacent(config: IconConfigV1, range: LayerRange, offset: -1 | 1) {
  const index = offset === -1 ? range.start - 1 : (range.indices?.at(-1) ?? range.start + range.count - 1) + 1;
  const parent = parentOf(config, range);
  if (!config.recipe.layers?.[index] || (parent && !contains(parent, index))) {
    return;
  }
  return sibling(config, index, parent);
}

export function canMove(config: IconConfigV1, range: LayerRange, offset: -1 | 1) {
  return !!adjacent(config, range, offset);
}

export function groupName(groups: ReadonlyArray<LayerGroup>, base: string) {
  const taken = new Set(groups.map((group) => group.name));
  let name = base;
  for (let i = 2; taken.has(name); i++) {
    name = `${base.slice(0, 95)} ${i}`;
  }
  return name;
}

function setGroups(state: StudioState, groups: ReadonlyArray<LayerGroup>, range?: LayerRange): StudioState {
  return {
    ...state,
    range,
    selected: range?.start ?? state.selected,
    config: { ...state.config, layerGroups: groups.length ? groups.toSorted(groupOrder) : undefined },
  };
}

/** After moving or removing the last sibling, a parent may now cover exactly its child. Keep the child. */
function compactFolders(groups: ReadonlyArray<LayerGroup>) {
  return groups.filter(
    (group, i) => !groups.slice(i + 1).some((other) => group.start === other.start && group.count === other.count),
  );
}

export function canDrop(config: IconConfigV1, range: LayerRange, target: LayerRange, placement: DropPlacement) {
  if (!validSelection(config, range) || !validSelection(config, target) || includesRange(range, target)) {
    return false;
  }
  const folder = matchingGroup(config, target);
  if ((placement === 'inside' || target.count > 1) && !folder) {
    return false;
  }
  return (
    (placement !== 'inside' && !parentOf(config, target)) ||
    rangeIndices(range).every((index) => config.recipe.layers?.[index]?.type !== 'group')
  );
}

/** Relocate an arbitrary selection while retaining all fully selected folders. The parent comes
 * from the drop target, because the same boundary can be inside or outside a folder. */
function relocate(
  state: StudioState,
  apply: Apply,
  range: LayerRange,
  target: LayerRange,
  placement: DropPlacement,
  grouping = false,
) {
  const { config } = state;
  const members = rangeIndices(range);
  const parent = placement === 'inside' ? matchingGroup(config, target) : parentOf(config, target);
  const boundary = target.start + (placement === 'before' ? 0 : target.count);
  const current = (config.recipe.layers ?? []).map((_, i) => i);
  const remaining = current.filter((i) => !contains(range, i));
  const start = remaining.filter((i) => i < boundary).length;
  const dest = { start, count: range.count };
  const order = remaining.toSpliced(start, 0, ...members);
  const groups: Array<LayerGroup> = [];
  for (const group of (config.layerGroups ?? []).toSorted(groupOrder)) {
    const keep = includesRange(range, group);
    const receives = parent && includesRange(group, parent);
    const positions = order.flatMap((original, i) => {
      const belongs = contains(group, original);
      return (contains(dest, i) ? receives || (keep && belongs) : belongs) ? [i] : [];
    });
    const first = positions[0];
    if (first !== undefined && (positions.length > 1 || group.count === 1)) {
      groups.push({ ...group, start: first, count: positions.length });
    }
  }
  if (grouping) {
    groups.push({ ...dest, id: crypto.randomUUID(), name: groupName(groups, 'Group') });
  }
  let next = state;
  for (const [to, original] of order.entries()) {
    const from = current.indexOf(original);
    if (from === to) {
      continue;
    }
    next = apply(next, { type: 'move-layer', index: from, offset: -1, distance: from - to });
    current.splice(from, 1);
    current.splice(to, 0, original);
  }
  const folders = compactFolders(groups);
  if (
    next === state &&
    folders.length === (config.layerGroups?.length ?? 0) &&
    folders.every((item) =>
      config.layerGroups?.some(
        (group) => group.name === item.name && group.count === item.count && group.start === item.start,
      ),
    )
  ) {
    return state;
  }
  return setGroups({ ...next, selected: start }, folders, range.count > 1 ? dest : undefined);
}

function duplicate(state: StudioState, range: LayerRange, apply: Apply) {
  const { count } = range;
  // A selection crossing a folder boundary lands beside the folder, never inside a partial selection.
  const parent = parentOf(state.config, range);
  const { start } = sibling(state.config, range.start, parent);
  const indices = rangeIndices(range);
  const layers = state.config.recipe.layers;
  const added = listLayerEntries({ layers: indices.flatMap((index) => layers?.[index] ?? []) }).length;
  if (listLayerEntries(state.config.recipe).length + added > MaxLayers) {
    return state;
  }
  let next = state;
  for (const [i, index] of indices.entries()) {
    next = apply(next, { type: 'duplicate-layer', index: index + i });
    if (index > start) {
      next = apply(next, { type: 'move-layer', index: index + i, offset: -1, distance: index - start });
    }
  }
  const groups = state.config.layerGroups ?? [];
  const copies: Array<LayerGroup> = [];
  for (const group of groups) {
    const whole = includesRange(range, group);
    if (whole) {
      copies.push({
        ...group,
        id: crypto.randomUUID(),
        name: groupName([...groups, ...copies], group.name.slice(0, 90) + ' Copy'),
        start: start + indices.indexOf(group.start),
      });
    }
    if (parent && includesRange(group, parent)) {
      copies.push({ ...group, count: group.count + count });
    } else {
      copies.push(group.start >= start ? { ...group, start: group.start + count } : group);
    }
  }
  return setGroups({ ...next, selected: start }, copies, count > 1 ? { start, count } : undefined);
}

/** Apply the same individual edits as the inspector, keeping variant overrides and color links in sync. */
export function editRange(
  state: StudioState,
  action: Exclude<GroupAction, { type: 'select-range' | 'toggle-lock' | 'hover-layer' }>,
  apply: Apply,
): StudioState {
  const groups = state.config.layerGroups ?? [];
  if (action.type === 'rename-group') {
    const name = action.name.trim();
    if (!name || name.length > 100 || groups.some((group) => group.name === name)) {
      return state;
    }
    const selected = groups.find(
      (group) => group.start === action.start && (action.count === undefined || group.count === action.count),
    );
    if (!selected) {
      return state;
    }
    return setGroups(
      state,
      groups.map((group) => (group === selected ? { ...group, name } : group)),
      state.range,
    );
  }
  if (action.type === 'transform-range') {
    let next = state;
    for (const [index, layout] of action.layouts) {
      next = apply(next, { type: 'update-layout', index, layout });
    }
    return next;
  }
  const { range } = action;
  if (!validSelection(state.config, range)) {
    return state;
  }
  const { start, count } = range;
  const indices = rangeIndices(range);
  if (action.type === 'move-range') {
    if (
      !canDrop(state.config, range, action.target, action.placement) ||
      indices.some((index) => {
        const item = state.initialLayers[index];
        return item && state.locked?.has(item);
      })
    ) {
      return state;
    }
    return relocate(state, apply, range, action.target, action.placement);
  }
  const group = matchingGroup(state.config, range);
  let next = state;
  switch (action.command) {
    case 'group':
      return canGroup(state.config, range)
        ? relocate(state, apply, range, sibling(state.config, start, parentOf(state.config, range)), 'before', true)
        : state;
    case 'ungroup':
      return group
        ? setGroups(
            state,
            groups.filter((item) => item !== group),
            range,
          )
        : state;
    case 'visibility': {
      if (count === 1) {
        return apply(state, { type: 'toggle-layer-visibility', index: start });
      }
      // Restoring a folder must not reveal intentionally hidden shapes or detach inherited visibility.
      const { config, design, initialLayers } = state;
      const recipe =
        design === 'mono' ? monoRecipe(config) : design === 'dark' && config.dark ? config.dark.recipe : config.recipe;
      const hiding = indices.some((index) => recipe.layers?.[index]?.visible !== false);
      const key = state.variantId && state.variantId !== 'default' ? state.variantId : design;
      const saved = new Map(state.groupVisibility?.[key]);
      for (const layer of saved.keys()) {
        if (!initialLayers.includes(layer)) {
          saved.delete(layer);
        }
      }
      const dark = design === 'dark' && darkOverrides(config);
      const mono = design === 'mono' && monoOverrides(config);
      for (const index of indices) {
        const layer = initialLayers[index];
        if (!layer) {
          continue;
        }
        if (hiding) {
          const hidden = recipe.layers?.[index]?.visible === false;
          const inherit =
            (dark && !dark.layers[index]?.includes('visible')) || (mono && mono[index]?.visible === undefined);
          saved.set(layer, hidden ? 'hide' : inherit ? 'inherit' : 'show');
          if (hidden) {
            continue;
          }
        } else {
          const restore = saved.get(layer);
          saved.delete(layer);
          if (restore === 'hide') {
            continue;
          }
          if (restore === 'inherit') {
            next = apply(next, { type: 'inherit-property', index, property: 'visible' });
            continue;
          }
        }
        next = apply(next, { type: 'toggle-layer-visibility', index });
      }
      return { ...next, groupVisibility: { ...state.groupVisibility, [key]: saved } };
    }
    case 'delete': {
      for (const index of indices.toReversed()) {
        next = apply(next, { type: 'delete-layer', index });
      }
      const remaining = groups.toSorted(groupOrder).flatMap((item) => {
        const size = item.count - indices.filter((i) => contains(item, i)).length;
        const from = item.start - indices.filter((i) => i < item.start).length;
        return size > 1 || (size === 1 && item.count === 1) ? [{ ...item, start: from, count: size }] : [];
      });
      return setGroups(next, compactFolders(remaining));
    }
    case 'duplicate':
      return duplicate(state, range, apply);
    case 'raise':
    case 'lower': {
      const raise = action.command === 'raise';
      const target = adjacent(state.config, range, raise ? -1 : 1);
      return target ? relocate(state, apply, range, target, raise ? 'before' : 'after') : state;
    }
  }
}
