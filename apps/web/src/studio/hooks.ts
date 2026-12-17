import { AllTargets, isTargetEnabled } from '@icon-studio/core/browser';
import { useEffect, useMemo, useRef, useState } from 'react';

import { previewSettingsKey, tileVariant } from '#engine/assignments';
import { plannedTiles } from '#engine/platform-layout';
import type { PlatformTile, PreviewTarget, PreviewRequest, PreviewResult } from '#engine/protocol';
import { SupersededError, createLazyStudioEngine } from '#engine/studio-engine';
import type { StudioEngine } from '#engine/studio-engine';
import type { StudioState } from '#studio/state';
import { checkRecipe } from '#studio/validation';
import type { RecipeCheck } from '#studio/validation';

const CheckDelayMs = 150;
const PlatformDelayMs = 200;
const MinPreviewSize = 256;
const PreviewSizeStep = 64;
const LargePreviewSize = 1024;
const ZoomDelayMs = 100;

export type RenderStatus = 'idle' | 'rendering' | 'error';

/** Round up so the displayed frame covers the canvas and small resizes can reuse it. */
export function getPreviewSize(backingSize: number): number {
  return Math.max(MinPreviewSize, Math.ceil(backingSize / PreviewSizeStep) * PreviewSizeStep);
}

/** The studio's render engine. Its worker starts on the first render request and stops on unmount. */
export function useStudioEngine(): StudioEngine {
  const [engine] = useState(createLazyStudioEngine);
  useEffect(() => () => engine.dispose(), [engine]);
  return engine;
}

export type PreviewView = Omit<PreviewRequest, 'size'>;

interface PreviewInput {
  readonly config: StudioState['config'];
  readonly files: StudioState['files'];
  readonly view: PreviewView;
  readonly size: number;
}

interface PreviewFrame {
  readonly input: PreviewInput;
  readonly result: PreviewResult;
}

/** Keeps the previous complete frame visible while the worker renders new edits. */
export function useCanvasPreview(
  engine: StudioEngine,
  config: StudioState['config'],
  files: StudioState['files'],
  view: PreviewView,
  backingSize: number | null,
  initial?: PreviewResult,
) {
  // Compare can start with the matching Studio frame and refine it only if necessary.
  const [frame, setFrame] = useState<PreviewFrame | null>(() =>
    initial ? { input: { config, files, view, size: initial.size }, result: initial } : null,
  );
  const [failure, setFailure] = useState<{ readonly input: PreviewInput; readonly message: string } | null>(null);
  const requested = useRef<PreviewInput | null>(null);
  const displayed = useRef(frame);
  const lifetime = useRef(0);
  const size = backingSize === null ? null : getPreviewSize(backingSize);
  const { enclosure, circleMask } = view;

  useEffect(
    () => () => {
      requested.current = null;
      lifetime.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (size === null) {
      return;
    }
    const generation = lifetime.current;
    const input = { config, files, view: { enclosure, circleMask }, size };
    const previous = requested.current;
    requested.current = input;
    if (coversPreview(displayed.current, input)) {
      return;
    }
    const draw = async () => {
      try {
        const result = await engine.renderPreview(config, files, { size, ...input.view });
        const current = requested.current;
        if (
          generation !== lifetime.current ||
          current === null ||
          current.files !== files ||
          !samePreviewView(current.view, input.view) ||
          (current !== input && coversPreview(displayed.current, current))
        ) {
          return;
        }
        const complete = { input, result };
        displayed.current = complete;
        setFrame(complete);
        if (current === input) {
          setFailure(null);
        }
      } catch (error_: unknown) {
        if (requested.current === input && !(error_ instanceof SupersededError)) {
          setFailure({ input, message: error_ instanceof Error ? error_.message : String(error_) });
        }
      }
    };
    // Rapid zoom steps share one large render. Edits still go to the worker immediately.
    if (size > LargePreviewSize && previous && samePreview(previous, input)) {
      const timer = setTimeout(() => void draw(), ZoomDelayMs);
      return () => clearTimeout(timer);
    }
    void draw();
  }, [engine, config, files, size, enclosure, circleMask]);

  const input = { config, files, view, size: size ?? 0 };
  const error = failure && failure.input.size === size && samePreview(failure.input, input) ? failure.message : null;
  return { result: frame?.result, isCurrent: coversPreview(frame, input), error };
}

function coversPreview(frame: PreviewFrame | null, input: PreviewInput) {
  return frame !== null && frame.result.size >= input.size && samePreview(frame.input, input);
}

function samePreview(a: PreviewInput, b: PreviewInput) {
  return a.config === b.config && a.files === b.files && samePreviewView(a.view, b.view);
}

function samePreviewView(a: PreviewView, b: PreviewView) {
  return a.enclosure === b.enclosure && a.circleMask === b.circleMask;
}

/** Validates the recipe shortly after each config or file edit (skips selection-only updates). */
export function useRecipeCheck(state: StudioState): RecipeCheck | null {
  const [check, setCheck] = useState<RecipeCheck | null>(null);
  const { config, files } = state;
  useEffect(() => {
    let isCurrent = true;
    const timer = setTimeout(() => {
      void (async () => {
        const result = await checkRecipe({ config, files });
        if (isCurrent) {
          setCheck(result);
        }
      })();
    }, CheckDelayMs);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [config, files]);
  return check;
}

export interface PreviewTile extends PlatformTile {
  readonly status?: 'rendering' | 'error';
  readonly variantName?: string;
}

export interface PlatformGrid {
  readonly tiles: ReadonlyArray<PreviewTile>;
  readonly completed: number;
  readonly total: number;
  readonly status: RenderStatus;
  readonly error: string | null;
}

/** Renders every platform tile while `isActive`, re-rendering shortly after edits. */
export function usePlatformGrid(
  engine: StudioEngine,
  state: StudioState,
  isActive: boolean,
  check: RecipeCheck | null,
): PlatformGrid {
  const { config, files } = state;
  const targets = useMemo(() => {
    const enabled: Array<PreviewTarget> = AllTargets.filter((target) => isTargetEnabled(config, target));
    if (config.output?.exports?.length) {
      enabled.push('custom');
    }
    return enabled;
  }, [config]);
  const [results, setResults] = useState(
    new Map<
      PreviewTarget,
      {
        readonly config: StudioState['config'];
        readonly files: StudioState['files'];
        readonly tiles: ReadonlyArray<PlatformTile>;
        readonly error?: string;
      }
    >(),
  );
  const valid = useMemo(() => {
    const current = new Map<PreviewTarget, ReadonlyArray<PlatformTile>>();
    const errors: Array<string> = [];
    for (const target of targets) {
      const result = results.get(target);
      const previous = result?.config;
      if (!result || !previous || result.files !== files) {
        continue;
      }
      if (
        previous !== config &&
        (previous.recipe !== config.recipe ||
          previous.layerGroups !== config.layerGroups ||
          previous.assetSources !== config.assetSources ||
          previous.assets !== config.assets ||
          previous.colorVariables !== config.colorVariables ||
          result.error ||
          previewSettingsKey(previous, target) !== previewSettingsKey(config, target))
      ) {
        continue;
      }
      current.set(target, result.tiles);
      if (result.error) {
        errors.push(result.error);
      }
    }
    return { current, errors };
  }, [targets, results, config, files]);
  const pending = targets.find((target) => !valid.current.has(target));
  useEffect(() => {
    if (!isActive || !pending) {
      return;
    }
    let active = true;
    async function render(target: PreviewTarget) {
      try {
        const { tiles } = await engine.renderPlatformGrid(config, files, target);
        if (active) {
          setResults((previous) => new Map(previous).set(target, { config, files, tiles }));
        }
      } catch (error: unknown) {
        const message = target + ': ' + (error instanceof Error ? error.message : String(error));
        if (active) {
          setResults((previous) => new Map(previous).set(target, { config, files, tiles: [], error: message }));
        }
      }
    }
    const timer = setTimeout(
      () => {
        void render(pending);
      },
      valid.current.size === 0 || valid.current.size === targets.length - 1 ? PlatformDelayMs : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [config, engine, files, isActive, pending, valid.current.size, targets.length]);
  const report = check?.ok ? check.report : null;
  const tiles = targets.flatMap((target): ReadonlyArray<PreviewTile> => {
    const current = valid.current.get(target);
    if (current?.length) {
      return current;
    }
    const previous = results.get(target)?.tiles;
    const layout = plannedTiles(target, config, report);
    return layout.map((slot) => ({
      ...slot,
      images: previous?.find((tile) => tile.id === slot.id)?.images ?? [],
      status: current ? 'error' : 'rendering',
    }));
  });
  return {
    tiles: tiles.map((tile) => {
      const id = tileVariant(config, tile);
      return {
        ...tile,
        variantName: id && config.variants?.[id]?.name,
        ...(tile.id === 'favicon-svg' && report?.favicon.glass && { note: 'SVG filters approximate Liquid Glass.' }),
      };
    }),
    completed: valid.current.size,
    total: targets.length,
    status: pending ? 'rendering' : valid.errors.length ? 'error' : 'idle',
    error: valid.errors.join(' ') || null,
  };
}
