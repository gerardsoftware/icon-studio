// The studio shell: owns the document state, the render engine, drag-and-drop import, the dialogs and the
// app-wide keyboard shortcuts.

import { HotkeysProvider } from '@tanstack/react-hotkeys';
import { CircleAlertIcon, FileArchiveIcon, FolderOpenIcon, XIcon } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { DragEvent } from 'react';

import { ExportDialog } from '#components/export-dialog';
import { Header } from '#components/header';
import { NewIconDialog } from '#components/new-icon-dialog';
import { useStudioInput } from '#components/motion';
import { ShortcutsDialog } from '#components/shortcuts-dialog';
import { ProjectHome } from '#components/project-library';
import { ShareDialog } from '#components/share-dialog';
import { Stage } from '#components/stage';
import { useWorkspace } from '#studio/workspace';
import type { StudioLocation } from '#studio/workspace';
import { Alert, AlertAction, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/ui/dialog';
import { Tabs } from '#components/ui/tabs';
import type { Preset } from '#presets/presets';
import { readClipboardImages, readPaste } from '#studio/clipboard';
import { ImageAccept, pickDirectory, pickFiles, readDroppedFiles } from '#studio/files';
import { groupAt, selectionRange } from '#studio/groups';
import type { RangeCommand } from '#studio/groups';
import { useRecipeCheck, useStudioEngine } from '#studio/hooks';
import { useStudioHotkeys } from '#studio/hotkeys';
import { buildImportAction, createImportAction } from '#studio/import';
import { getDesignConfig, getLayers, isLocked } from '#studio/state';
import type { ImportedFile, StudioAction } from '#studio/state';
import { useTheme } from '#studio/theme';

export function StudioApp(props: StudioLocation) {
  return (
    <HotkeysProvider>
      <Studio {...props} />
    </HotkeysProvider>
  );
}

function Studio(location: StudioLocation) {
  useStudioInput();
  const tab = location.view ?? 'design';
  const home = location.view === undefined;
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const dragDepth = useRef(0);
  const engine = useStudioEngine();
  const workspace = useWorkspace(location, engine, setError);
  const { state, dispatch, projectKey, ready, go: setTab, blocker } = workspace;
  const check = useRecipeCheck(state);
  const theme = useTheme();
  useEffect(() => {
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme.mode === 'dark' ? '#101010' : '#ffffff');
  }, [theme.mode]);

  useEffect(() => {
    if (import.meta.env.PROD && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
        setError('Offline access unavailable. ' + String(error));
      });
    }
  }, []);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [isAppleOpen, setIsAppleOpen] = useState(false);
  const [isNewOpen, setIsNewOpen] = useState(false);
  // A canvas drag edits a draft of one layer; layer and history shortcuts would change the recipe under it.
  const [isGestureActive, setIsGestureActive] = useState(false);
  const isModalOpen =
    isShareOpen || isExportOpen || isShortcutsOpen || isNewOpen || isAppleOpen || blocker.status === 'blocked';
  const editingConfig = useMemo(() => getDesignConfig(state.config, state.design), [state.config, state.design]);
  const editing = { ...state, config: editingConfig };
  const layerCount = getLayers(editing).length;
  const selected = state.selected;

  const canEditLayers =
    ready &&
    tab === 'design' &&
    !isModalOpen &&
    !isGestureActive &&
    !(state.design === 'mono' && state.config.androidThemed === 'asset');

  const importPaste = useEffectEvent(importEntries);
  useEffect(() => {
    if (!canEditLayers) {
      return;
    }
    function onPaste(event: ClipboardEvent) {
      const data = event.clipboardData;
      if (
        !data ||
        event.defaultPrevented ||
        document.activeElement?.closest('input, textarea, select, [contenteditable], [role="textbox"], [role="dialog"]')
      ) {
        return;
      }
      const images = readPaste(data);
      if (images) {
        event.preventDefault();
        void importPaste(images);
      }
    }
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [canEditLayers]);

  function onImport() {
    void pickFiles('.json,.zip,application/json,application/zip', false).then(importFiles);
  }

  function openApple(folder: boolean) {
    setIsAppleOpen(false);
    const picker = folder ? pickDirectory() : pickFiles('.icon,.zip,application/zip', false);
    void picker.then((uploads) => importFiles(uploads, true));
  }

  function choosePreset(preset: Preset) {
    setIsNewOpen(false);
    workspace.start({ type: 'load-preset', preset });
  }

  function editSelection(command: RangeCommand) {
    if (selected === null) {
      return;
    }
    const range = state.range ??
      (command === 'ungroup' ? groupAt(state.config, selected) : undefined) ?? { start: selected, count: 1 };
    dispatch({ type: 'edit-range', range, command });
  }

  function selectStep(offset: -1 | 1) {
    if (layerCount === 0) {
      return;
    }
    if (selected === null) {
      dispatch({ type: 'select-layer', index: offset === 1 ? 0 : layerCount - 1 });
      return;
    }
    dispatch({ type: 'select-layer', index: Math.min(Math.max(selected + offset, 0), layerCount - 1) });
  }

  useStudioHotkeys(
    {
      undo: () => dispatch({ type: 'undo' }),
      redo: () => dispatch({ type: 'redo' }),
    },
    ready && !isModalOpen && !isGestureActive,
  );
  useStudioHotkeys(
    {
      selectAll: (event) => {
        event.preventDefault();
        const indices = getLayers(editing).flatMap((layer, index) =>
          layer.visible === false || isLocked(state, index) ? [] : [index],
        );
        const range = selectionRange(indices);
        dispatch(
          range && range.count > 1
            ? { type: 'select-range', range }
            : { type: 'select-layer', index: range?.start ?? null },
        );
      },
      toggleVisibility: () => editSelection('visibility'),
      groupLayers: () => editSelection('group'),
      ungroupLayers: () => editSelection('ungroup'),
      duplicateLayer: () => editSelection('duplicate'),
      deleteLayer: () => editSelection('delete'),
      raiseLayer: () => editSelection('raise'),
      lowerLayer: () => editSelection('lower'),
      selectNext: () => selectStep(1),
      selectPrevious: () => selectStep(-1),
    },
    canEditLayers && !home,
  );
  useStudioHotkeys(
    {
      showDesign: () => setTab('design'),
      showBuild: () => setTab('build'),
      showRecipe: () => setTab('recipe'),
      openExport: () => setIsExportOpen(true),
      saveProject: () => void workspace.save(),
    },
    ready && !isModalOpen,
  );
  useStudioHotkeys(
    {
      openImport: onImport,
      toggleTheme: () => theme.setPreference(theme.mode === 'dark' ? 'light' : 'dark'),
    },
    !isModalOpen,
  );
  useStudioHotkeys(
    { showShortcuts: () => setIsShortcutsOpen((isOpen) => !isOpen) },
    !isShareOpen && !isExportOpen && !isNewOpen && !isAppleOpen && blocker.status !== 'blocked',
  );

  function dispatchImport(action: StudioAction) {
    if (home || action.type === 'load-preset' || (action.type === 'import' && action.recipe)) {
      workspace.start(action);
      return;
    }
    setError(null);
    dispatch(action);
    setTab('design');
  }

  async function importFiles(files: ReadonlyArray<File>, apple = false) {
    if (files.length === 0) {
      return;
    }
    try {
      dispatchImport(await createImportAction(files, apple));
    } catch (error_: unknown) {
      setError(error_ instanceof Error ? error_.message : String(error_));
    }
  }

  async function importEntries(pending: Promise<ReadonlyArray<ImportedFile>>) {
    try {
      const entries = await pending;
      if (entries.length === 0) {
        return;
      }
      dispatchImport(await buildImportAction(entries));
    } catch (error_: unknown) {
      setError(error_ instanceof Error ? error_.message : String(error_));
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    dragDepth.current = 0;
    setIsDragging(false);
    void importEntries(readDroppedFiles(event.dataTransfer));
  }

  const fileActions = {
    onNew: () => setIsNewOpen(true),
    onOpenApple: () => setIsAppleOpen(true),
    onImport,
    onImportFolder: () => void pickDirectory().then(importFiles),
  };
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        if (value === 'design' || value === 'build' || value === 'recipe') {
          setTab(value);
        }
      }}
      className="h-dvh flex-col gap-0 overflow-hidden bg-canvas text-sm text-foreground"
      onDragEnter={(event) => {
        // Crossing a child fires another enter before the previous target's leave.
        if (event.dataTransfer.types.includes('Files')) {
          dragDepth.current++;
          setIsDragging(true);
        }
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault();
        }
      }}
      onDragLeave={() => {
        if (dragDepth.current > 0) {
          dragDepth.current--;
          if (!dragDepth.current) {
            setIsDragging(false);
          }
        }
      }}
      onDrop={onDrop}
    >
      {ready && (
        <Header
          {...fileActions}
          check={check}
          onSave={() => void workspace.save()}
          onShare={() => setIsShareOpen(true)}
          saveLabel={workspace.saveLabel}
          onHome={() => setTab()}
          onShowRecipe={() => setTab('recipe')}
        />
      )}
      {error && (
        <Alert variant="destructive" className="rounded-none border-x-0 border-t-0 bg-destructive/10">
          <CircleAlertIcon aria-hidden="true" />
          <AlertDescription>{error}</AlertDescription>
          <AlertAction>
            <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setError(null)}>
              <XIcon aria-hidden="true" />
            </Button>
          </AlertAction>
        </Alert>
      )}
      {workspace.openingShare ? (
        <main className="m-auto p-6 text-center" role="status">
          Opening shared project…
        </main>
      ) : home ? (
        <ProjectHome
          {...fileActions}
          engine={engine}
          library={workspace.library}
          onPreset={choosePreset}
          onError={setError}
        />
      ) : !ready ? (
        <main className="m-auto max-w-md space-y-4 p-6 text-center">
          {workspace.failure ? (
            <>
              <h1 className="text-lg font-semibold">Unable to Open Project</h1>
              <p>{workspace.failure}</p>
              <Button onClick={() => setTab()}>Back to Projects</Button>
            </>
          ) : (
            <p role="status">Opening project…</p>
          )}
        </main>
      ) : (
        <Stage
          onEditVariant={(id) => {
            dispatch({ type: 'select-variant', id });
            setTab('design');
          }}
          projectKey={projectKey}
          saved={workspace.saved}
          state={state}
          editing={editing}
          dispatch={dispatch}
          engine={engine}
          check={check}
          tab={tab}
          onError={setError}
          onExport={() => setIsExportOpen(true)}
          onAddImage={() => void pickFiles(ImageAccept, true).then(importFiles)}
          onPasteImage={() => void importEntries(readClipboardImages())}
          hasHotkeys={!isModalOpen}
          onGestureChange={setIsGestureActive}
        />
      )}
      <div
        aria-hidden={!isDragging}
        className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/5 p-3 transition-[opacity,border-color] duration-120 ease-(--studio-ease-out) aria-hidden:border-primary/30 aria-hidden:opacity-0 aria-hidden:duration-90"
      >
        <span className="rounded-lg border bg-background px-4 py-2 text-center text-sm font-medium text-link shadow-md">
          Drop images to add layers or a project to open it
        </span>
      </div>
      <ShareDialog state={state} engine={engine} open={isShareOpen} onOpenChange={setIsShareOpen} />
      <ExportDialog state={state} engine={engine} isOpen={isExportOpen} onOpenChange={setIsExportOpen} />
      <NewIconDialog engine={engine} open={isNewOpen} onOpenChange={setIsNewOpen} onChoose={choosePreset} />
      <Dialog open={isAppleOpen} onOpenChange={setIsAppleOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Open Apple Icon</DialogTitle>
            <DialogDescription>
              Select the entire .icon folder, including its Assets folder, or open a zipped copy.
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-2 max-[360px]:flex-col">
            <Button className="min-[360px]:flex-1" onClick={() => openApple(true)}>
              <FolderOpenIcon aria-hidden="true" /> Choose Folder
            </Button>
            <Button className="min-[360px]:flex-1" variant="outline" onClick={() => openApple(false)}>
              <FileArchiveIcon aria-hidden="true" /> Choose ZIP
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) {
            blocker.reset?.();
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Leave This Project?</DialogTitle>
            <DialogDescription>
              Unsaved changes will be lost. Keep editing to save your project first.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => blocker.reset?.()}>
              Keep Editing
            </Button>
            <Button variant="destructive" disabled={workspace.saving} onClick={() => blocker.proceed?.()}>
              Discard Changes
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <ShortcutsDialog isOpen={isShortcutsOpen} onOpenChange={setIsShortcutsOpen} />
    </Tabs>
  );
}
