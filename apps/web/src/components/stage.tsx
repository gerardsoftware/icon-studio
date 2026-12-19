// The center stage: the interactive canvas, the platform grid and the recipe with its validation report.

import { outputDirectories } from '@icon-studio/core/browser';
import type { EnclosurePolicy } from '@icon-studio/core/browser';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover';
import {
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  WandSparklesIcon,
  CheckIcon,
  CircleAlertIcon,
  RotateCcwIcon,
  PackageIcon,
  Redo2Icon,
  Undo2Icon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch } from 'react';

import { IconButton, SelectField, SwitchField, Segmented } from '#components/controls';
import type { Option } from '#components/controls';
import { canAnimate } from '#components/motion';
import { Inspector } from '#components/inspector';
import { PlatformSettings, TargetLabels } from '#components/platform-settings';
import { RecipeCode, useRecipeFolds } from '#components/recipe-code';
import { VariablesContext } from '#components/variables';
import type { PreviewTarget } from '#engine/protocol';
import { LayerSidebar } from '#components/layer-sidebar';
import type { CanvasImports } from '#components/canvas-menu';
import { InteractiveCanvas } from '#components/interactive-canvas';
import type { Backdrop, MonoCanvas } from '#components/interactive-canvas';
import { Alert, AlertDescription } from '#components/ui/alert';
import { RecipeSidebar } from '#components/recipe-sidebar';
import { Button } from '#components/ui/button';
import { PlatformTileCard } from '#components/platform-tile-card';
import { ScrollArea } from '#components/ui/scroll-area';
import { TabsContent } from '#components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/ui/tooltip';
import { groupPlatformTiles } from '#engine/platform-layout';
import type { StudioEngine } from '#engine/studio-engine';
import { planRecipeExport } from '#studio/recipe-export';
import type { AssetMode } from '#studio/recipe-export';
import { usePlatformGrid } from '#studio/hooks';
import { rangeIndices } from '#studio/groups';
import type { CanvasCommand } from '#studio/canvas-geometry';
import { ImageCache } from '#studio/layer-art';
import { changedProperties } from '#studio/layer-properties';
import { planOptimization } from '#studio/optimize';
import { canRedo, canUndo, exportRecipeDocument } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';
import type { RecipeCheck } from '#studio/validation';

export type StageTab = 'design' | 'build' | 'recipe';

const EnclosureOptions: ReadonlyArray<Option<EnclosurePolicy>> = [
  { value: 'squircle', label: 'Squircle' },
  { value: 'square', label: 'Square' },
  { value: 'transparent', label: 'None' },
];

const BackdropOptions: ReadonlyArray<Option<Backdrop>> = [
  { value: 'dots', label: 'Grid' },
  { value: 'checkered', label: 'Checkered' },
  { value: 'wallpaper', label: 'Wallpaper' },
];

export function Stage(
  props: CanvasImports & {
    readonly state: StudioState;
    readonly editing: StudioState;
    readonly projectKey: number;
    readonly saved?: Pick<StudioState, 'config' | 'files'>;
    readonly dispatch: Dispatch<StudioAction>;
    readonly engine: StudioEngine;
    readonly check: RecipeCheck | null;
    readonly tab: StageTab;
    readonly onEditVariant: (id: string) => void;
    readonly onExport: () => void;
    readonly onError: (message: string) => void;
    /** Whether shortcuts are live: false while a dialog is open. */
    readonly hasHotkeys: boolean;
    /** Reports whether a canvas drag or scale is in progress. */
    readonly onGestureChange: (isActive: boolean) => void;
  },
) {
  // The canvas and layer list share the same decoded images and visible bounds.
  const [imageVersion, setImageVersion] = useState(0);
  const [images] = useState(
    () => new ImageCache(() => setImageVersion((version) => version + 1), props.engine.paintArtwork),
  );
  // Strict Mode immediately reattaches the same image cache. Keep URLs alive for that mount.
  const cacheMounted = useRef(false);
  useEffect(() => {
    cacheMounted.current = true;
    return () => {
      cacheMounted.current = false;
      queueMicrotask(() => {
        if (!cacheMounted.current) {
          images.dispose();
        }
      });
    };
  }, [images]);
  const canvasCommand = useRef<Dispatch<CanvasCommand>>(null);
  const [schema, setSchema] = useState<{ key: number; enabled: boolean }>();
  const [assetMode, setAssetMode] = useState<AssetMode>('embedded');
  const [phoneInspector, setPhoneInspector] = useState(false);
  const standalone = props.state.design === 'mono' && props.state.config.androidThemed === 'asset';
  const selected = standalone ? null : props.editing.selected;
  const changed = useMemo(() => {
    const fields = new Map<number, ReadonlySet<string>>();
    if (selected !== null && props.state.design === 'default') {
      for (const index of props.state.range ? rangeIndices(props.state.range) : [selected]) {
        fields.set(index, changedProperties(props.state, index));
      }
    }
    return fields;
  }, [selected, props.state]);
  if (phoneInspector && selected === null) {
    setPhoneInspector(false);
  }
  return (
    <>
      <TabsContent
        value="design"
        data-inspecting={phoneInspector}
        className="studio-workspace grid min-h-0 grid-rows-2 overflow-clip sm:grid-cols-2 lg:grid-cols-[20rem_minmax(0,1fr)_20rem] lg:grid-rows-1"
      >
        <VariablesContext value={{ state: props.state, dispatch: props.dispatch, changed }}>
          <aside
            aria-label="Design"
            className="design-panel col-start-1 row-start-2 flex min-h-0 min-w-0 flex-col border-t bg-background sm:border-r lg:row-start-1 lg:border-t-0"
          >
            <LayerSidebar
              engine={props.engine}
              check={props.check}
              images={images}
              state={props.editing}
              project={props.state}
              dispatch={props.dispatch}
              onError={props.onError}
              onAddImage={props.onAddImage}
              onEditLayer={(layer) => {
                props.dispatch(
                  typeof layer === 'number'
                    ? { type: 'select-layer', index: layer }
                    : { type: 'select-range', range: layer },
                );
                setPhoneInspector(true);
              }}
            />
          </aside>
          <div className="@container/stage relative col-start-1 row-start-1 flex min-h-0 min-w-0 sm:col-span-2 lg:col-span-1 lg:col-start-2">
            <StudioView
              key={props.projectKey}
              canvasCommand={canvasCommand}
              project={{ state: props.state, check: props.check }}
              images={images}
              imageVersion={imageVersion}
              state={props.editing}
              mono={props.state.design === 'mono' ? { state: props.state, check: props.check } : undefined}
              dispatch={props.dispatch}
              engine={props.engine}
              hasHotkeys={props.hasHotkeys && props.tab === 'design'}
              onGestureChange={props.onGestureChange}
              onEditLayer={() => setPhoneInspector(true)}
              onAddImage={props.onAddImage}
              onPasteImage={props.onPasteImage}
            />
            <div
              role="group"
              aria-label="History"
              className="absolute top-3 left-3 z-10 flex gap-1 rounded-xl border bg-background p-1 shadow-md"
            >
              <IconButton
                label="Undo"
                disabled={!canUndo(props.state)}
                onClick={() => props.dispatch({ type: 'undo' })}
              >
                <Undo2Icon aria-hidden="true" />
              </IconButton>
              <IconButton
                label="Redo"
                disabled={!canRedo(props.state)}
                onClick={() => props.dispatch({ type: 'redo' })}
              >
                <Redo2Icon aria-hidden="true" />
              </IconButton>
            </div>
          </div>
          <aside
            aria-label="Layer Properties"
            className="layer-inspector col-start-1 row-start-2 flex min-h-0 min-w-0 flex-col border-t bg-background sm:col-start-2 lg:col-start-3 lg:row-start-1 lg:border-t-0 lg:border-l"
          >
            <Inspector
              state={props.editing}
              check={props.check}
              dispatch={(action: StudioAction | CanvasCommand) => {
                if (action.type === 'align' || action.type === 'rotate-selection') {
                  canvasCommand.current?.(action);
                } else {
                  props.dispatch(action);
                }
              }}
              standalone={standalone}
              onBack={() => setPhoneInspector(false)}
            />
          </aside>
        </VariablesContext>
      </TabsContent>
      <TabsContent value="build" className="min-h-0">
        <PlatformView
          onEditVariant={props.onEditVariant}
          check={props.check}
          state={props.state}
          dispatch={props.dispatch}
          onError={props.onError}
          engine={props.engine}
          onExport={props.onExport}
          isActive={props.tab === 'build'}
        />
      </TabsContent>
      <TabsContent value="recipe" className="@container min-h-0 overflow-hidden">
        <RecipeView
          saved={props.saved}
          includeSchema={schema?.key === props.projectKey ? schema.enabled : !!props.state.config.documentSchema}
          onSchemaChange={(enabled) => setSchema({ key: props.projectKey, enabled })}
          assetMode={assetMode}
          onAssetModeChange={setAssetMode}
          onError={props.onError}
          state={props.state}
          check={props.check}
          engine={props.engine}
          dispatch={props.dispatch}
        />
      </TabsContent>
    </>
  );
}

function StudioView(
  props: CanvasImports & {
    readonly images: ImageCache;
    readonly project: MonoCanvas;
    readonly canvasCommand: React.RefObject<Dispatch<CanvasCommand> | null>;
    readonly imageVersion: number;
    readonly mono?: MonoCanvas;
    readonly onEditLayer: () => void;
    readonly state: StudioState;
    readonly dispatch: Dispatch<StudioAction>;
    readonly engine: StudioEngine;
    readonly hasHotkeys: boolean;
    readonly onGestureChange: (isActive: boolean) => void;
  },
) {
  const [enclosure, setEnclosure] = useState<EnclosurePolicy>('squircle');
  const [circleMask, setCircleMask] = useState(false);
  const [backdrop, setBackdrop] = useState<Backdrop>('dots');
  const view = useMemo(() => ({ enclosure, circleMask }), [enclosure, circleMask]);

  return (
    <InteractiveCanvas
      images={props.images}
      canvasCommand={props.canvasCommand}
      project={props.project}
      imageVersion={props.imageVersion}
      mono={props.mono}
      state={props.state}
      dispatch={props.dispatch}
      engine={props.engine}
      view={view}
      backdrop={backdrop}
      onEditLayer={props.onEditLayer}
      onAddImage={props.onAddImage}
      onPasteImage={props.onPasteImage}
      hasHotkeys={props.hasHotkeys}
      onGestureChange={props.onGestureChange}
    >
      <Popover>
        <Tooltip>
          <TooltipTrigger
            render={<PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Preview Settings" />} />}
          >
            <SlidersHorizontalIcon aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>Preview Settings</TooltipContent>
        </Tooltip>
        <PopoverContent
          side="top"
          align="end"
          sideOffset={10}
          className="z-50 flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg outline-none"
        >
          <PopoverTitle className="text-sm font-semibold">Preview Settings</PopoverTitle>
          {!props.mono && (
            <>
              <SelectField label="Shape" value={enclosure} options={EnclosureOptions} onChange={setEnclosure} />
              <SwitchField label="Circle Mask" checked={circleMask} onChange={setCircleMask} />
            </>
          )}
          <SelectField label="Backdrop" value={backdrop} options={BackdropOptions} onChange={setBackdrop} />
        </PopoverContent>
      </Popover>
    </InteractiveCanvas>
  );
}

function PlatformView(props: {
  readonly onEditVariant: (id: string) => void;
  readonly onExport: () => void;
  readonly check: RecipeCheck | null;
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly onError: (message: string) => void;
  readonly engine: StudioEngine;
  readonly isActive: boolean;
}) {
  const grid = usePlatformGrid(props.engine, props.state, props.isActive, props.check);
  const groups = groupPlatformTiles(grid.tiles);
  const outputPaths = props.state.config.output?.targets;
  const directories = outputDirectories(outputPaths);
  const [surface, setSurface] = useState<'checker' | 'light' | 'dark'>('checker');
  const previews = useRef<HTMLDivElement>(null);
  const [highlight, setHighlight] = useState<PreviewTarget | null>(null);
  const highlightTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(highlightTimer.current), []);

  function locate(target: PreviewTarget) {
    const section = previews.current?.querySelector(`[data-platform="${target}"]`);
    if (!section) {
      return;
    }
    section.scrollIntoView({
      block: 'start',
      behavior: canAnimate() ? 'smooth' : 'instant',
    });
    setHighlight(target);
    window.clearTimeout(highlightTimer.current);
    highlightTimer.current = window.setTimeout(() => setHighlight(null), 3000);
  }

  return (
    <div className="flex h-full min-w-0 flex-col md:flex-row">
      <aside
        aria-label="Platform Settings"
        className="flex h-[48%] min-h-0 shrink-0 flex-col border-b bg-background md:h-auto md:w-80 md:border-r md:border-b-0"
      >
        <ScrollArea className="min-h-0 flex-1">
          <PlatformSettings
            previews={groups.map(({ target }) => target)}
            onEditVariant={props.onEditVariant}
            onLocate={locate}
            state={props.state}
            dispatch={props.dispatch}
            onError={props.onError}
          />
        </ScrollArea>
        <footer className="flex shrink-0 gap-2 border-t px-4 py-2 md:py-3">
          <Button
            variant="outline"
            disabled={
              !Object.values(props.state.config.targets ?? {}).some(Boolean) &&
              !Object.values(outputPaths ?? {}).some(Boolean)
            }
            onClick={() => props.dispatch({ type: 'reset-targets' })}
          >
            <RotateCcwIcon aria-hidden="true" /> Reset All
          </Button>
          <Button className="flex-1" aria-haspopup="dialog" onClick={props.onExport}>
            <PackageIcon aria-hidden="true" data-icon="inline-start" />
            Export
          </Button>
        </footer>
      </aside>

      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div ref={previews} className="flex flex-col gap-6 p-4">
          <span className="sr-only" role="status">
            {grid.status === 'rendering' && `Rendering platform ${grid.completed + 1} of ${grid.total}`}
          </span>
          {groups.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-medium text-muted-foreground">Preview Background</span>
              <Segmented<'checker' | 'light' | 'dark'>
                label="Preview Background"
                value={surface}
                options={[
                  { value: 'checker', label: 'Checkerboard' },
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' },
                ]}
                onChange={setSurface}
              />
            </div>
          )}
          {grid.error && (
            <Alert variant="destructive">
              <CircleAlertIcon aria-hidden="true" />
              <AlertDescription>{grid.error}</AlertDescription>
            </Alert>
          )}
          {grid.status === 'idle' && !grid.tiles.length && (
            <p className={mutedText}>Enable a platform to preview its files.</p>
          )}
          {groups.map(({ target, cards }) => (
            <section
              key={target}
              data-platform={target}
              aria-labelledby={`previews-${target}`}
              className="scroll-mt-4 space-y-3"
            >
              <div className="flex items-baseline gap-2">
                <h2 className="shrink-0 text-sm font-semibold" id={`previews-${target}`}>
                  {target === 'custom' ? 'Custom Exports' : TargetLabels[target]}
                </h2>
                {target !== 'custom' && outputPaths?.[target] && (
                  <span className="truncate font-mono text-xs text-muted-foreground" title={outputPaths[target]}>
                    {directories[target] || '.'}/
                  </span>
                )}
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-3 sm:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] sm:gap-4">
                {cards.map((tile) => (
                  <PlatformTileCard
                    key={tile.id}
                    tile={tile}
                    directory={target === 'custom' ? undefined : directories[target]}
                    surface={surface}
                    onError={props.onError}
                    highlighted={highlight === target}
                  />
                ))}
              </div>
            </section>
          ))}
          {groups.some(({ target }) => target === 'ios' || target === 'macos') && (
            <p className={mutedText}>
              Apple previews show the PNG and ICNS files. The system renders the separate layered .icon files on device.
            </p>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function RecipeView(props: {
  readonly saved?: Pick<StudioState, 'config' | 'files'>;
  readonly includeSchema: boolean;
  readonly onSchemaChange: (enabled: boolean) => void;
  readonly assetMode: AssetMode;
  readonly onAssetModeChange: (mode: AssetMode) => void;
  readonly onError: (message: string) => void;
  readonly dispatch: Dispatch<StudioAction>;
  readonly engine: StudioEngine;
  readonly state: StudioState;
  readonly check: RecipeCheck | null;
}) {
  const [view, setView] = useState<'json' | 'diff'>('json');
  const plan = useMemo(() => planOptimization(props.state), [props.state]);
  const [edit, setEdit] = useState<{ before: StudioState['config']; after: StudioState['config'] }>();
  const canRevert = edit?.after === props.state.config && edit.before === props.state.past.at(-1)?.config;
  const document = useMemo(() => exportRecipeDocument(props.state, 'wrapper'), [props.state]);
  const output = useMemo(
    () => planRecipeExport(document, props.assetMode, props.includeSchema),
    [document, props.assetMode, props.includeSchema],
  );
  const folds = useRecipeFolds(output.text);
  // Compare portable documents so a path change in the export settings never hides edits to the artwork.
  const comparison = useMemo(
    () =>
      view === 'diff' && props.saved
        ? {
            before: JSON.stringify(exportRecipeDocument(props.saved, 'wrapper'), null, 2) + '\n',
            after: JSON.stringify(document, null, 2) + '\n',
          }
        : undefined,
    [view, props.saved, document],
  );

  return (
    <div className="flex h-full min-w-0 flex-col @3xl:flex-row">
      <RecipeSidebar {...props} output={output} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <div className="flex shrink-0 items-center gap-2 border-b px-3 py-2.5">
          <Segmented<'json' | 'diff'>
            label="Recipe View"
            value={view}
            options={[
              { value: 'json', label: 'icon.json' },
              { value: 'diff', label: 'Changes' },
            ]}
            onChange={setView}
          />
          <div className="ml-auto flex items-center gap-2">
            {view === 'json' && (
              <div className="flex items-center">
                <IconButton label="Collapse All" disabled={!folds.canCollapse} onClick={folds.collapseAll}>
                  <ChevronsDownUpIcon aria-hidden="true" />
                </IconButton>
                <IconButton label="Expand All" disabled={!folds.hasFolds} onClick={folds.expandAll}>
                  <ChevronsUpDownIcon aria-hidden="true" />
                </IconButton>
              </div>
            )}
            {canRevert ? (
              <>
                <span role="status" className="hidden items-center gap-1 text-xs text-success @md:flex">
                  <CheckIcon aria-hidden="true" className="size-3.5" /> Optimized
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    props.dispatch({ type: 'undo' });
                  }}
                >
                  <Undo2Icon aria-hidden="true" /> Undo
                </Button>
              </>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!plan}
                      onClick={() => {
                        if (plan) {
                          props.dispatch({ type: 'optimize', plan });
                          setEdit({ before: plan.before.config, after: plan.changes.config });
                        }
                      }}
                    />
                  }
                >
                  <WandSparklesIcon aria-hidden="true" /> Optimize
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  {plan
                    ? 'Convert embedded SVGs to editable shapes and remove unused artwork.'
                    : 'No embedded SVG layers to optimize.'}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
        <RecipeCode folds={folds} text={output.text} diff={view === 'diff'} comparison={comparison} />
      </div>
    </div>
  );
}

const mutedText = 'text-xs text-muted-foreground';
