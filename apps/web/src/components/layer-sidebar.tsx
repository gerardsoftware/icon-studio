// Basic artwork and background controls with optional layer and export settings.

import { listLayerEntries } from '@icon-studio/core/browser';
import type { LayerSpec } from '@icon-studio/core/browser';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import {
  LockKeyholeIcon,
  LockKeyholeOpenIcon,
  ChevronRightIcon,
  GroupIcon,
  ComponentIcon,
  LayersIcon,
  UngroupIcon,
  CircleIcon,
  EyeIcon,
  EyeOffIcon,
  FolderIcon,
  ImageIcon,
  EllipsisIcon,
  PencilIcon,
  FilePlus2Icon,
  RotateCcwIcon,
  ShapesIcon,
  SlidersHorizontalIcon,
  SparkleIcon,
  SquareIcon,
  UploadIcon,
  XIcon,
} from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MouseEvent, DragEvent, ReactNode } from 'react';

import { IconButton, fieldLabel, Section } from '#components/controls';
import { LayerActions, layerMenuItem, menuSurface } from '#components/layer-menu';
import { BackgroundFill } from '#components/background-fill';
import { canAnimate } from '#components/motion';
import { Button } from '#components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '#components/ui/collapsible';
import { Input } from '#components/ui/input';
import { Label } from '#components/ui/label';
import { VariablesSection, NameInput } from '#components/variables';
import { ScrollArea } from '#components/ui/scroll-area';
import { cn } from '#lib/utils';
import { ShapeLabels, ShapeSvgs, Shapes } from '#presets/presets';
import type { ShapeKind } from '#presets/presets';
import { AssetsSection } from '#components/assets-section';
import { instanceSource, studioAssets } from '#studio/assets';
import { deconstruct } from '#studio/optimize';
import { assetStatus, createLayerAsset } from '#studio/declare-asset';
import { darkOverrides } from '#studio/dark';
import { ImageAccept, pickFiles, readUpload } from '#studio/files';
import {
  canDrop,
  canGroup,
  contains,
  groupsAt,
  matchingGroup,
  rangeIndices,
  toggleSelection,
  rangeVisible,
} from '#studio/groups';
import type { DropPlacement, LayerGroup, LayerRange } from '#studio/groups';
import { resolveSource } from '#studio/layer-art';
import type { ImageCache } from '#studio/layer-art';
import type { StudioEngine } from '#engine/studio-engine';
import type { RecipeCheck } from '#studio/validation';
import { VariantsSection } from '#components/variant-settings';
import { getLayers, isLocked } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

const ShapeKinds: ReadonlyArray<ShapeKind> = ['circle', 'rounded-square', 'spark'];

const ShapeIcons: Readonly<Record<ShapeKind, ReactNode>> = {
  circle: <CircleIcon aria-hidden="true" />,
  'rounded-square': <SquareIcon aria-hidden="true" />,
  spark: <SparkleIcon aria-hidden="true" />,
};

interface SidebarEditor {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly onError: (message: string) => void;
}

interface LayerEditor extends SidebarEditor {
  readonly images: ImageCache;
  readonly onAddImage: () => void;
  readonly onEditLayer: (layer: number | LayerGroup) => void;
}

export function LayerSidebar(
  props: LayerEditor & {
    readonly project: StudioState;
    readonly engine: StudioEngine;
    readonly check: RecipeCheck | null;
  },
) {
  const { project, dispatch } = props;
  const assets = useMemo(() => studioAssets(project.config), [project.config]);
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="flex flex-col">
        <Label className="grid grid-cols-[6.25rem_minmax(0,1fr)] gap-2.5 border-b px-4 py-3">
          <span className={fieldLabel}>Icon Name</span>
          <Input
            value={project.config.recipe.name ?? ''}
            placeholder="Untitled Icon"
            maxLength={100}
            onChange={(event) => dispatch({ type: 'rename', name: event.currentTarget.value })}
            onBlur={() => dispatch({ type: 'commit-history' })}
          />
        </Label>
        <VariantsSection engine={props.engine} check={props.check} state={project} dispatch={dispatch} />
        <Section
          title="Background"
          action={
            project.design === 'mono' && (
              <LockKeyholeIcon aria-label="Background Locked" className="size-4 text-muted-foreground" />
            )
          }
        >
          <BackgroundFill key={project.variantId ?? project.design} state={project} dispatch={dispatch} />
        </Section>
        {!(project.design === 'mono' && project.config.androidThemed === 'asset') && (
          <LayerStack {...props} assets={assets} />
        )}
        <AssetsSection assets={assets} state={project} dispatch={dispatch} onError={props.onError} />
        {project.design !== 'mono' && <VariablesSection state={project} dispatch={dispatch} />}
      </div>
    </ScrollArea>
  );
}

const LayerMotion = { duration: 150, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' };

interface LayerRow {
  readonly name: string;
  readonly key: string;
  readonly depth: number;
  readonly range: LayerRange;
  readonly group?: LayerGroup;
  readonly layer?: LayerSpec;
  readonly isSelected: boolean;
  readonly children?: Array<LayerRow>;
}

function folderKey(group: LayerGroup) {
  return 'folder-' + (group.id ?? group.name);
}

function layerRows(state: StudioState) {
  const rows: Array<LayerRow> = [];
  const selected = state.range && matchingGroup(state.config, state.range);
  for (const [index, layer] of getLayers(state).entries()) {
    const parents = groupsAt(state.config, index);
    let branch = rows;
    for (const [depth, group] of parents.entries()) {
      const key = folderKey(group);
      if (group.start === index) {
        branch.push({
          key,
          depth,
          range: group,
          group,
          name: group.name,
          isSelected: group === selected,
          children: [],
        });
      }
      branch = branch.at(-1)?.children ?? branch;
    }
    branch.push({
      key: 'layer-' + (layer.id ?? index),
      name: layer.name ?? `Layer ${index + 1}`,
      depth: parents.length,
      range: { start: index, count: 1 },
      layer,
      isSelected: state.range ? !selected && contains(state.range, index) : state.selected === index,
    });
  }
  return rows;
}

function dropPlacement(row: LayerRow, event: DragEvent<HTMLDivElement>): DropPlacement {
  const rect = event.currentTarget.getBoundingClientRect();
  const position = (event.clientY - rect.top) / rect.height;
  if (row.group && position >= 0.25 && position <= 0.75) {
    return 'inside';
  }
  return position < 0.5 ? 'before' : 'after';
}

const RevealAction = 'pointer-fine:opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100';

function LayerStack(
  props: LayerEditor & { readonly project: StudioState; readonly assets: ReturnType<typeof studioAssets> },
) {
  const { state, dispatch, onError } = props;
  const layers = getLayers(state);
  const overrides = props.project.design === 'dark' ? darkOverrides(props.project.config).layers : undefined;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const list = useRef<HTMLUListElement>(null);
  const previous = useRef({ count: layers.length, preset: state.presetId });
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const range = state.range;
  const selectedGroup = range && matchingGroup(state.config, range);
  const rows = layerRows(state);
  const [departing, setDeparting] = useState<LayerRow | null>(null);
  const exitRow = useRef<HTMLDivElement>(null);
  const dragging = useRef<LayerRange | null>(null);
  const [drop, setDrop] = useState<{ key: string; placement: DropPlacement } | null>(null);
  const beforeDrop = useRef<Map<string, DOMRect> | null>(null);
  if (departing) {
    let branch = rows;
    for (const parent of groupsAt(state.config, departing.range.start).slice(0, departing.depth)) {
      branch = branch.find((row) => row.key === folderKey(parent))?.children ?? branch;
    }
    const index = branch.findIndex((row) => row.range.start >= departing.range.start);
    branch.splice(index < 0 ? branch.length : index, 0, departing);
  }

  // A canvas selection can be inside any number of collapsed folders.
  const [revealed, setRevealed] = useState<{
    index: number | null;
    range?: LayerRange;
    count: number;
    groups?: StudioState['config']['layerGroups'];
  }>({
    index: null,
    count: 0,
  });
  if (
    revealed.index !== state.selected ||
    revealed.range !== range ||
    revealed.count !== layers.length ||
    revealed.groups !== state.config.layerGroups
  ) {
    setRevealed({ index: state.selected, range, count: layers.length, groups: state.config.layerGroups });
    if (state.selected !== null) {
      setOpen(true);
      const visible = new Set(collapsed);
      for (const index of range ? rangeIndices(range) : [state.selected]) {
        for (const group of groupsAt(state.config, index)) {
          if (!selectedGroup || group.count > selectedGroup.count) {
            visible.delete(folderKey(group));
          }
        }
      }
      if (visible.size !== collapsed.size) {
        setCollapsed(visible);
      }
    }
  }

  useLayoutEffect(() => {
    if (open && state.selected !== null) {
      list.current
        ?.querySelector('[data-layer-row][aria-current="true"]:not([inert])')
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [state.selected, range, layers.length, state.presetId, collapsed, open]);

  function toggleFolder(group: LayerGroup) {
    const resulting = new Set(collapsed);
    const key = folderKey(group);
    if (resulting.has(key)) {
      resulting.delete(key);
    } else {
      resulting.add(key);
      const selection = range ? rangeIndices(range) : state.selected === null ? [] : [state.selected];
      if (selection.some((index) => contains(group, index)) && (!selectedGroup || selectedGroup.count < group.count)) {
        dispatch({ type: 'select-range', range: group });
      }
    }
    setCollapsed(resulting);
  }

  function selectRow(event: MouseEvent<HTMLElement>, row: LayerRow) {
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      const selection = toggleSelection(state.selected, range, row.range);
      dispatch(
        selection && selection.count > 1
          ? { type: 'select-range', range: selection }
          : { type: 'select-layer', index: selection?.start ?? null },
      );
    } else {
      props.onEditLayer(row.group ?? row.range.start);
    }
  }

  function clearDrag() {
    dragging.current = null;
    setDrop(null);
  }

  function dragRow(event: DragEvent<HTMLDivElement>, row: LayerRow, commit: boolean) {
    const source = dragging.current;
    if (!source) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    const placement = dropPlacement(row, event);
    const allowed = canDrop(state.config, source, row.range, placement);
    event.dataTransfer.dropEffect = allowed ? 'move' : 'none';
    if (commit) {
      clearDrag();
      if (allowed) {
        if (list.current && canAnimate()) {
          beforeDrop.current = new Map(
            Array.from(list.current.querySelectorAll<HTMLElement>('[data-layer-row]'), (node) => [
              node.dataset.layerRow ?? '',
              node.getBoundingClientRect(),
            ]),
          );
        }
        dispatch({ type: 'move-range', range: source, target: row.range, placement });
      }
    } else if (!allowed) {
      setDrop(null);
    } else {
      // A drop after an expanded folder goes below its last visible descendant.
      let marker = row;
      while (placement === 'after' && !collapsed.has(marker.key)) {
        const last = marker.children?.at(-1);
        if (!last) {
          break;
        }
        marker = last;
      }
      if (drop?.placement !== placement || drop.key !== marker.key) {
        setDrop({ key: marker.key, placement });
      }
    }
  }

  // Capture only a committed drop. Drag targets stay fixed while the pointer is moving.
  useLayoutEffect(() => {
    const before = beforeDrop.current;
    beforeDrop.current = null;
    if (!list.current || !before || !canAnimate()) {
      return;
    }
    const positions = Array.from(list.current.querySelectorAll<HTMLElement>('[data-layer-row]'), (node) => ({
      node,
      from: before.get(node.dataset.layerRow ?? ''),
      to: node.getBoundingClientRect(),
    }));
    for (const { node, from, to } of positions) {
      if (!from) {
        continue;
      }
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (dx || dy) {
        const selected = node.ariaCurrent === 'true';
        const backgroundColor = selected
          ? 'color-mix(in oklab, var(--primary) 10%, var(--background))'
          : 'var(--background)';
        const surface = { backgroundColor, zIndex: selected ? 1 : 0 };
        node.animate(
          [
            { ...surface, transform: `translate(${dx}px,${dy}px)` },
            { ...surface, transform: 'none' },
          ],
          LayerMotion,
        );
      }
    }
  });

  // Uploads and duplicates select the first inserted layer. Remounts from reordering or renaming stay still.
  useLayoutEffect(() => {
    const { count, preset } = previous.current;
    previous.current = { count: layers.length, preset: state.presetId };
    const added = preset === state.presetId ? layers.length - count : 0;
    if (added <= 0 || !list.current || state.selected === null || !canAnimate()) {
      return;
    }
    for (let index = state.selected; index < state.selected + added; index++) {
      list.current.querySelector('[data-layer="' + index + '"]:not([inert])')?.animate(
        [
          { opacity: 0, transform: 'translateY(-4px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        LayerMotion,
      );
    }
  }, [layers.length, state.presetId, state.selected]);

  // Deletion updates the document immediately. Only an inert visual copy remains for the exit.
  useLayoutEffect(() => {
    if (!departing || !exitRow.current) {
      return;
    }
    const animation = exitRow.current.animate(
      [
        { opacity: 1, transform: 'translateY(0)' },
        { opacity: 0, transform: 'translateY(-4px)' },
      ],
      { ...LayerMotion, fill: 'forwards' },
    );
    animation.onfinish = () => setDeparting(null);
    return () => animation.cancel();
  }, [departing]);

  async function replaceImage(index: number, childIndex?: number) {
    try {
      const [upload] = await pickFiles(ImageAccept, false);
      if (upload) {
        dispatch({ type: 'replace-image', index, childIndex, file: await readUpload(upload) });
      }
    } catch (error: unknown) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }

  function addShape(kind: ShapeKind) {
    dispatch({
      type: 'add-layer',
      name: ShapeLabels[kind],
      shape: Shapes[kind],
      file: { path: `${kind}.svg`, content: ShapeSvgs[kind] },
    });
  }

  function renderRow(row: LayerRow): ReactNode {
    const { layer, group, name, key, isSelected } = row;
    const index = row.range.start;
    const isLeaving = row === departing;
    const hidden = !rangeVisible(state.config, row.range);
    const ids = rangeIndices(row.range);
    const locked = ids.every((i) => isLocked(state, i));
    const expanded = !collapsed.has(key);
    const subject = group ? 'Group' : 'Layer';
    const source = isSelected && range ? range : row.range;
    const mutable = !rangeIndices(source).some((i) => isLocked(state, i));
    const canRename = state.design === 'default' && !ids.some((i) => isLocked(state, i));
    const rename = renaming === key && canRename;
    const marker = drop?.key === key && drop.placement;
    const node = layer?.type === 'group' || group;
    const asset = { ...row.range, name, group: !!node };
    const reference = instanceSource(props.project.config, row.range);
    const instance = reference && props.assets.get(reference);
    const linked =
      instance && instance.instances.some((range) => range.start === index && range.count === row.range.count);
    const content = (
      <div
        data-slot="layer-row"
        data-layer-row={key}
        data-layer={group ? undefined : index}
        ref={isLeaving ? exitRow : undefined}
        inert={isLeaving}
        aria-current={isSelected ? 'true' : undefined}
        onMouseEnter={() => {
          if (!dragging.current) {
            dispatch({ type: 'hover-layer', range: row.range });
          }
        }}
        onMouseLeave={() => dispatch({ type: 'hover-layer' })}
        onDragOver={(event) => dragRow(event, row, false)}
        onDrop={(event) => dragRow(event, row, true)}
        style={{ marginInlineStart: Math.min(5, row.depth) * 18 }}
        className={cn(
          'group/row relative flex h-9 items-center gap-0.5 rounded-lg pr-1 pl-2 transition-colors hover:bg-muted aria-current:bg-primary/10 aria-current:text-link',
          group && 'pl-0',
          row.depth > 0 &&
            'before:absolute before:-top-0.5 before:-left-2 before:h-[calc(100%+0.125rem)] before:w-px before:bg-border',
          marker === 'inside' && 'bg-primary/10 ring-2 ring-primary ring-inset',
          marker &&
            marker !== 'inside' &&
            'after:absolute after:inset-x-0 after:h-0.5 after:rounded-full after:bg-primary',
          marker === 'before' && 'after:-top-0.5',
          marker === 'after' && 'after:-bottom-0.5',
        )}
      >
        {group && (
          <CollapsibleTrigger
            render={
              <Button size="icon-xs" variant="ghost" className="hover:bg-transparent aria-expanded:bg-transparent" />
            }
            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${name}`}
          >
            <ChevronRightIcon aria-hidden="true" className={cn('section-chevron size-3.5', expanded && 'rotate-90')} />
          </CollapsibleTrigger>
        )}
        {rename ? (
          <NameInput
            name={name}
            autoFocus
            label={subject + ' Name'}
            isTaken={(value) =>
              group
                ? (state.config.layerGroups?.some((item) => item.name === value) ?? false)
                : listLayerEntries(state.config.recipe).some((entry) => entry.layer.name?.trim() === value)
            }
            onCancel={() => setRenaming(null)}
            onSave={(value) => {
              dispatch(
                group
                  ? { type: 'rename-group', start: index, count: group.count, name: value }
                  : { type: 'rename-layer', index, name: value },
              );
              setRenaming(null);
            }}
          />
        ) : (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={(event) => selectRow(event, row)}
              onDoubleClick={() => {
                if (canRename) {
                  setRenaming(key);
                }
              }}
              draggable={mutable}
              onDragStart={(event) => {
                if (!mutable) {
                  event.preventDefault();
                  return;
                }
                dragging.current = source;
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('application/x-icon-studio-layer', key);
                dispatch({ type: 'hover-layer' });
              }}
              onDragEnd={clearDrag}
              className={cn(
                'h-full min-w-0 flex-1 justify-start gap-2 px-0 text-[13px] font-normal hover:bg-transparent',
                group && 'font-medium',
                hidden && 'opacity-45',
              )}
            >
              {linked ? (
                <ComponentIcon aria-hidden="true" className="size-4 shrink-0 text-violet-500" />
              ) : node ? (
                <FolderIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <ShapePreview images={props.images} files={state.files} src={layer?.src} />
              )}
              <span className="truncate" title={name}>
                {name}
              </span>
              {group && !expanded && (
                <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums" aria-hidden="true">
                  {group.count}
                </span>
              )}
            </Button>
            <IconButton
              label={(locked ? 'Unlock ' : 'Lock ') + subject}
              onClick={() => dispatch({ type: 'toggle-lock', index, range: group })}
              className={cn(!locked && RevealAction)}
            >
              {locked ? <LockKeyholeIcon aria-hidden="true" /> : <LockKeyholeOpenIcon aria-hidden="true" />}
            </IconButton>
            <IconButton
              label={(hidden ? 'Show ' : 'Hide ') + subject}
              onClick={() => dispatch({ type: 'edit-range', range: row.range, command: 'visibility' })}
              className={cn(!hidden && RevealAction)}
            >
              {hidden ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
            </IconButton>
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Actions for ${name}`}
                    className="text-muted-foreground hover:text-foreground"
                  />
                }
              >
                <EllipsisIcon aria-hidden="true" />
              </MenuTrigger>
              <MenuContent align="end" sideOffset={4} className={menuSurface}>
                <MenuItem className={layerMenuItem} onSelect={() => props.onEditLayer(group ?? index)}>
                  <SlidersHorizontalIcon aria-hidden="true" /> Edit {subject}
                </MenuItem>
                <MenuItem disabled={!canRename} className={layerMenuItem} onSelect={() => setRenaming(key)}>
                  <PencilIcon aria-hidden="true" /> Rename
                </MenuItem>
                {canRename && linked && resolveSource(state.files, instance.source)?.mimeType === 'image/svg+xml' && (
                  <MenuItem
                    className={layerMenuItem}
                    onSelect={() => {
                      try {
                        dispatch({
                          type: 'edit-assets',
                          before: props.project.config,
                          changes: deconstruct(props.project, instance, row.range),
                        });
                      } catch (error) {
                        onError(error instanceof Error ? error.message : 'Could not deconstruct this asset.');
                      }
                    }}
                  >
                    <LayersIcon />
                    Deconstruct
                  </MenuItem>
                )}
                {canRename && !assetStatus(props.project, asset) && (
                  <MenuItem
                    className={layerMenuItem}
                    onSelect={() => createLayerAsset(props.project, asset, dispatch, onError)}
                  >
                    <FilePlus2Icon aria-hidden="true" /> Use as Asset
                  </MenuItem>
                )}
                {layer &&
                  !locked &&
                  state.design !== 'mono' &&
                  (layer.type === 'group' ? (
                    layer.layers?.map((child, childIndex) => (
                      <MenuItem
                        key={childIndex}
                        className={layerMenuItem}
                        onSelect={() => void replaceImage(index, childIndex)}
                      >
                        <UploadIcon aria-hidden="true" /> Replace {child.name ?? `image ${childIndex + 1}`}
                      </MenuItem>
                    ))
                  ) : (
                    <MenuItem className={layerMenuItem} onSelect={() => void replaceImage(index)}>
                      <UploadIcon aria-hidden="true" /> Replace Image
                    </MenuItem>
                  ))}
                {!node && !locked && overrides?.[index]?.includes('src') && (
                  <MenuItem
                    className={layerMenuItem}
                    onSelect={() => dispatch({ type: 'inherit-property', index, property: 'src' })}
                  >
                    <RotateCcwIcon aria-hidden="true" /> Inherit Default Image
                  </MenuItem>
                )}
                <LayerActions
                  state={state}
                  dispatch={dispatch}
                  index={index}
                  range={isSelected && range ? range : group}
                  onDelete={() => setDeparting(!group && source.count === 1 && canAnimate() ? row : null)}
                />
              </MenuContent>
            </Menu>
          </>
        )}
      </div>
    );
    if (!group) {
      return <li key={isLeaving ? 'departing' : key}>{content}</li>;
    }
    return (
      <Collapsible key={key} render={<li />} open={expanded} onOpenChange={() => toggleFolder(group)}>
        {content}
        <CollapsibleContent>
          <ul className="flex flex-col gap-0.5 pt-0.5">{row.children?.map(renderRow)}</ul>
        </CollapsibleContent>
      </Collapsible>
    );
  }

  return (
    <Section
      title="Layers"
      open={open}
      onOpenChange={setOpen}
      action={
        range &&
        (selectedGroup || canGroup(state.config, range)) &&
        !rangeIndices(range).some((index) => isLocked(state, index)) && (
          <IconButton
            label={selectedGroup ? 'Ungroup' : 'Group Layers'}
            onClick={() => dispatch({ type: 'edit-range', range, command: selectedGroup ? 'ungroup' : 'group' })}
          >
            {selectedGroup ? <UngroupIcon aria-hidden="true" /> : <GroupIcon aria-hidden="true" />}
          </IconButton>
        )
      }
    >
      {rows.length > 0 && (
        <ul
          ref={list}
          aria-label="Layers"
          className="flex flex-col gap-0.5"
          onDragLeave={(event) => {
            if (!event.currentTarget.matches(':hover')) {
              setDrop(null);
            }
          }}
        >
          {rows.map(renderRow)}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Button variant={layers.length ? 'outline' : 'default'} className="flex-1" onClick={props.onAddImage}>
          <UploadIcon data-icon="inline-start" aria-hidden="true" />
          {layers.length ? 'Add Image' : 'Upload Image'}
        </Button>
        <Menu>
          <MenuTrigger render={<Button variant="outline" aria-label="Add Shape" />}>
            <ShapesIcon data-icon="inline-start" aria-hidden="true" />
            Shape
          </MenuTrigger>
          <MenuContent align="end" sideOffset={4} className={menuSurface}>
            {ShapeKinds.map((kind) => (
              <MenuItem key={kind} className={layerMenuItem} onSelect={() => addShape(kind)}>
                {ShapeIcons[kind]}
                {ShapeLabels[kind]}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      </div>
    </Section>
  );
}

export function ArtworkSettings(props: SidebarEditor) {
  const { state, dispatch } = props;
  const assets = state.config.assets;
  async function uploadFavicon() {
    try {
      const [file] = await pickFiles('.svg,image/svg+xml', false);
      if (file) {
        dispatch({ type: 'set-asset', asset: 'favicon', file: await readUpload(file) });
      }
    } catch (error: unknown) {
      props.onError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <AssetRow
      label="Favicon"
      path={assets?.favicon}
      onUpload={() => void uploadFavicon()}
      onClear={() => dispatch({ type: 'clear-asset', asset: 'favicon' })}
    />
  );
}

function AssetRow(props: {
  readonly label: string;
  readonly path: string | undefined;
  readonly uploadLabel?: string;
  readonly onUpload: () => void;
  readonly onClear: () => void;
}) {
  return (
    <div className="grid grid-cols-[6.25rem_minmax(0,1fr)_auto] items-center gap-2">
      <span className={fieldLabel}>{props.label}</span>
      <span className={cn('truncate text-xs text-foreground', !props.path && 'text-muted-foreground italic')}>
        {props.path ? getDisplayName(props.path) : 'Automatic'}
      </span>
      <span className="flex items-center">
        <IconButton label={props.uploadLabel ?? `Upload ${props.label} SVG`} onClick={props.onUpload}>
          <UploadIcon aria-hidden="true" />
        </IconButton>
        <IconButton label={`Clear ${props.label}`} disabled={!props.path} onClick={props.onClear}>
          <XIcon aria-hidden="true" />
        </IconButton>
      </span>
    </div>
  );
}

function getDisplayName(path: string) {
  if (path.startsWith('data:')) {
    return 'Embedded Artwork';
  }
  return path.trimStart().startsWith('<') ? 'Inline SVG' : path;
}

function ShapePreview({
  images,
  files,
  src,
}: {
  readonly images: ImageCache;
  readonly files: StudioState['files'];
  readonly src?: string;
}) {
  const source = src && resolveSource(files, src);
  const mask = source && images.thumbnailMask(source);
  return mask ? (
    <span aria-hidden="true" className="size-4 shrink-0 bg-current" style={{ mask }} />
  ) : (
    <ImageIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
  );
}
