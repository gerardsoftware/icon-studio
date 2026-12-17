import { useBlocker, useLocation, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

import type { StageTab } from '#components/stage';
import type { StudioEngine } from '#engine/studio-engine';
import { DefaultPreset } from '#presets/presets';
import { openProjectLibrary, projectThumbnail } from '#studio/projects';
import type { ProjectLibrary } from '#studio/projects';
import { projectConfig } from '#studio/variants';
import { openSnapshot, SharePrefix } from '#studio/share';
import { createStudioState, studioReducer } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

export interface StudioLocation {
  readonly view?: StageTab;
  readonly id?: string;
}

interface SavedDocument {
  readonly id?: string;
  readonly config: StudioState['config'];
  readonly files: StudioState['files'];
  readonly locked?: StudioState['locked'];
  readonly guides?: StudioState['guides'];
}

const workspaceRoute = '/{-$view}/{-$id}' as const;

export function useWorkspace(
  { view, id }: StudioLocation,
  engine: StudioEngine,
  report: (message: string | null) => void,
) {
  const navigate = useNavigate();
  const [library, setLibrary] = useState<ProjectLibrary | null>(null);
  const [state, setState] = useState(() => createStudioState(DefaultPreset));
  const [saved, setSaved] = useState<SavedDocument>({
    config: state.config,
    files: state.files,
    locked: state.locked,
    guides: state.guides,
  });
  const [projectKey, setProjectKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const savingRef = useRef(false);
  const home = !view;
  const ready = !home && (id === saved.id || (saving && !id));
  const dirty =
    ready &&
    (projectConfig(state.config) !== projectConfig(saved.config) ||
      state.files !== saved.files ||
      state.locked !== saved.locked ||
      state.guides !== saved.guides);
  const dispatch = useCallback((action: StudioAction) => setState((current) => studioReducer(current, action)), []);

  useEffect(() => {
    let active = true;
    let connection: ProjectLibrary | undefined;
    void openProjectLibrary().then(
      (result) => {
        if (!active) {
          result.close();
          return;
        }
        connection = result;
        setLibrary(result);
      },
      () => {
        if (active) {
          const message = 'Browser storage is unavailable. Download icon.json from Recipe to keep your work.';
          setFailure(message);
          report(message);
        }
      },
    );
    return () => {
      active = false;
      connection?.close();
    };
  }, [report]);

  // A document boundary clears history. Switching views of the same document keeps it intact.
  const documentKey = home ? 'home' : id ? 'project/' + id : 'draft';
  const [previousKey, setPreviousKey] = useState(documentKey);
  if (previousKey !== documentKey) {
    setPreviousKey(documentKey);
    if (library) {
      setFailure(null);
    }
    if (home || (!id && saved.id)) {
      const blank = createStudioState(DefaultPreset);
      setState(blank);
      setSaved({ config: blank.config, files: blank.files });
      setProjectKey((key) => key + 1);
    }
  }

  useEffect(() => {
    if (!library || !id || id === saved.id) {
      return;
    }
    let active = true;
    void library.open(id).then(
      (opened) => {
        if (active) {
          setState(opened);
          setSaved({ id, config: opened.config, files: opened.files, locked: opened.locked, guides: opened.guides });
          setProjectKey((key) => key + 1);
          report(null);
        }
      },
      (error: unknown) => {
        if (active) {
          setFailure(error instanceof Error ? error.message : String(error));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [library, id, saved.id, report]);

  const blocker = useBlocker({
    withResolver: true,
    disabled: !dirty && !saving,
    enableBeforeUnload: dirty || saving,
    shouldBlockFn: ({ next }) => !('view' in next.params) || !next.params.view || next.params.id !== id,
  });

  function go(tab?: StageTab) {
    void navigate({ to: workspaceRoute, params: { view: tab, id: tab ? id : undefined } });
  }

  function start(action: StudioAction, replace = false) {
    if (savingRef.current) {
      return;
    }
    const blank = createStudioState(DefaultPreset);
    const next = studioReducer(home ? blank : state, action);
    setState(home ? { ...next, past: [] } : next);
    const baseline = action.type === 'load-preset' && action.preset === DefaultPreset ? next : blank;
    setSaved({ config: baseline.config, files: baseline.files });
    setProjectKey((key) => key + 1);
    report(null);
    void navigate({ to: workspaceRoute, params: { view: 'design', id: undefined }, replace, ignoreBlocker: true });
  }

  const hash = useLocation({ select: (location) => location.hash });
  const openingShare = home && hash.startsWith(SharePrefix);
  const openShared = useEffectEvent((action: StudioAction) => start(action, true));
  useEffect(() => {
    if (!openingShare) {
      return;
    }
    let active = true;
    void openSnapshot(hash).then(
      (action) => {
        if (active) {
          openShared(action);
        }
      },
      () => {
        if (active) {
          report('Could not open the shared project. Ask for the complete link or the icon.json file.');
          void navigate({ to: workspaceRoute, params: { view: undefined, id: undefined }, replace: true });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [openingShare, hash, navigate, report]);

  async function save() {
    if (!ready || savingRef.current) {
      return;
    }
    if (!library) {
      report('Local storage is unavailable. Download icon.json from Recipe to keep your work.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const thumbnail = await projectThumbnail(engine, state);
      const projectId = await library.save(state, thumbnail, id);
      setSaved({ id: projectId, config: state.config, files: state.files, locked: state.locked, guides: state.guides });
      dispatch({ type: 'commit-history' });
      report(null);
      if (!id) {
        await navigate({ to: workspaceRoute, params: { view, id: projectId }, replace: true, ignoreBlocker: true });
      }
    } catch (error) {
      report('Could not save this project. ' + (error instanceof Error ? error.message : String(error)));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return {
    state,
    dispatch,
    start,
    save,
    go,
    library,
    projectKey,
    openingShare,
    saved: saved.id ? saved : undefined,
    ready,
    failure,
    blocker,
    saving,
    saveLabel: saving ? 'Saving…' : id && !dirty ? 'Saved' : 'Save',
  };
}
