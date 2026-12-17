import { useFormatForDisplay } from '@tanstack/react-hotkeys';
import { MenuItem, MenuSeparator, MenuShortcut } from '@ui-sdk/react/menu';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  FolderInputIcon,
  FolderOutputIcon,
  GroupIcon,
  LockKeyholeIcon,
  LockKeyholeOpenIcon,
  UngroupIcon,
  Trash2Icon,
} from 'lucide-react';
import type { Dispatch } from 'react';

import { cn } from '#lib/utils';
import { StudioHotkeys } from '#studio/hotkeys';
import type { StudioHotkeyId } from '#studio/hotkeys';
import { canDrop, canGroup, canMove, groupAt, groupsAt, matchingGroup, rangeIndices, parentOf } from '#studio/groups';
import type { LayerRange, RangeCommand } from '#studio/groups';
import { isLocked } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

export const menuSurface =
  'z-50 max-h-[var(--available-height)] min-w-48 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg outline-none';
export const layerMenuItem =
  'flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none select-none hover:bg-accent focus:bg-accent data-highlighted:bg-accent data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0';

export function MenuKey({ action }: { readonly action: StudioHotkeyId }) {
  const format = useFormatForDisplay();
  const key = StudioHotkeys[action].keys[0];
  return key && <MenuShortcut className="ml-auto pl-5 text-xs text-muted-foreground">{format(key)}</MenuShortcut>;
}

export function ActionSeparator() {
  return <MenuSeparator className="-mx-1 my-1 h-px bg-border" />;
}

export function LayerActions(props: {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly index: number;
  readonly range?: LayerRange;
  readonly onDelete?: () => void;
}) {
  const { index, state, dispatch } = props;
  const range = props.range ?? { start: index, count: 1 };
  const parent = props.range ? matchingGroup(state.config, range) : groupAt(state.config, index);
  const candidate = props.range ?? { start: index, count: 2 };
  const indices = rangeIndices(range);
  const container = parentOf(state.config, range);
  const next = groupsAt(state.config, range.start + range.count).find(
    (folder) => folder.start === range.start + range.count,
  );
  const run = (command: RangeCommand) => dispatch({ type: 'edit-range', range, command });
  const locked = indices.every((i) => isLocked(state, i));
  const lockAction = (
    <MenuItem className={layerMenuItem} onSelect={() => dispatch({ type: 'toggle-lock', index, range })}>
      {locked ? <LockKeyholeOpenIcon aria-hidden="true" /> : <LockKeyholeIcon aria-hidden="true" />}
      {locked ? 'Unlock' : 'Lock'} {props.range ? 'Selection' : 'Layer'}
    </MenuItem>
  );
  if (indices.some((i) => isLocked(state, i))) {
    return lockAction;
  }
  return (
    <>
      {lockAction}
      {parent && !rangeIndices(parent).some((i) => isLocked(state, i)) && (
        <MenuItem
          className={layerMenuItem}
          onSelect={() => dispatch({ type: 'edit-range', range: parent, command: 'ungroup' })}
        >
          <UngroupIcon aria-hidden="true" /> Ungroup <MenuKey action="ungroupLayers" />
        </MenuItem>
      )}
      {canGroup(state.config, candidate) && !rangeIndices(candidate).some((i) => isLocked(state, i)) && (
        <MenuItem
          className={layerMenuItem}
          onSelect={() => dispatch({ type: 'edit-range', range: candidate, command: 'group' })}
        >
          <GroupIcon aria-hidden="true" /> {props.range ? 'Group Layers' : 'Group With Below'}{' '}
          {props.range && <MenuKey action="groupLayers" />}
        </MenuItem>
      )}
      {container && (
        <MenuItem
          className={layerMenuItem}
          onSelect={() => dispatch({ type: 'move-range', range, target: container, placement: 'after' })}
        >
          <FolderOutputIcon aria-hidden="true" /> Move Out of Group
        </MenuItem>
      )}
      {next && !range.indices && canDrop(state.config, range, next, 'inside') && (
        <MenuItem
          className={layerMenuItem}
          onSelect={() => dispatch({ type: 'move-range', range, target: next, placement: 'inside' })}
        >
          <FolderInputIcon aria-hidden="true" /> <span className="max-w-48 truncate">Move Into {next.name}</span>
        </MenuItem>
      )}
      <MenuItem className={layerMenuItem} onSelect={() => run('duplicate')}>
        <CopyIcon aria-hidden="true" /> Duplicate <MenuKey action="duplicateLayer" />
      </MenuItem>
      {canMove(state.config, range, -1) && (
        <MenuItem className={layerMenuItem} onSelect={() => run('raise')}>
          <ArrowUpIcon aria-hidden="true" /> Move Up <MenuKey action="raiseLayer" />
        </MenuItem>
      )}
      {canMove(state.config, range, 1) && (
        <MenuItem className={layerMenuItem} onSelect={() => run('lower')}>
          <ArrowDownIcon aria-hidden="true" /> Move Down <MenuKey action="lowerLayer" />
        </MenuItem>
      )}
      <ActionSeparator />
      <MenuItem
        destructive
        className={cn(layerMenuItem, 'text-destructive')}
        onSelect={() => {
          props.onDelete?.();
          run('delete');
        }}
      >
        <Trash2Icon aria-hidden="true" /> {state.design === 'mono' ? 'Delete From All Modes' : 'Delete'}
        <MenuKey action="deleteLayer" />
      </MenuItem>
    </>
  );
}
