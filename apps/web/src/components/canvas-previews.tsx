import { MoonIcon, SunIcon } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch } from 'react';

import { Button } from '#components/ui/button';
import { Segmented } from '#components/controls';
import { VariantArtwork, variantList, MonoPreview, MonoIcon, useMonoMask } from '#components/variant-settings';
import type { PreviewResult } from '#engine/protocol';
import { cn } from '#lib/utils';
import type { CanvasView } from '#studio/canvas-geometry';
import type { StudioEngine } from '#engine/studio-engine';
import type { StudioAction, StudioState } from '#studio/state';
import type { RecipeCheck } from '#studio/validation';

interface Project {
  readonly state: StudioState;
  readonly check: RecipeCheck | null;
}

export function PreviewCanvas({
  result,
  className,
  label = 'Icon Preview',
}: {
  result: PreviewResult;
  className: string;
  label?: string;
}) {
  const { rgba, size } = result;
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    ref.current?.getContext('2d')?.putImageData(new ImageData(rgba, size, size), 0, 0);
  }, [rgba, size]);
  return <canvas ref={ref} width={size} height={size} role="img" aria-label={label} className={className} />;
}

export function CompareDesigns({
  project,
  engine,
  canvasView,
  dispatch,
  onClose,
}: {
  project: Project;
  engine: StudioEngine;
  canvasView: CanvasView;
  dispatch: Dispatch<StudioAction>;
  onClose: () => void;
}) {
  const { state, check } = project;
  const [surface, setSurface] = useState<'checker' | 'light' | 'dark'>('checker');
  const { panX, panY, zoom } = canvasView;
  const variants = variantList(state);
  return (
    <div
      role="group"
      aria-label="Compare Variants"
      className="absolute inset-x-3 top-3 bottom-16 flex flex-col gap-3 @lg/stage:inset-x-5"
    >
      <div className="ml-auto flex h-8 max-[340px]:mt-11 shrink-0 items-center rounded-lg bg-background shadow-sm ring-1 ring-border">
        <Segmented<'checker' | 'light' | 'dark'>
          label="Comparison Background"
          value={surface}
          options={[
            { value: 'checker', label: 'Checkerboard' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
          onChange={setSurface}
        />
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] content-start justify-items-center gap-2 overflow-y-auto @lg/stage:gap-3 overscroll-contain p-1 [container-type:size] @lg/stage:grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] @lg/stage:content-[safe_center]">
        {variants.map(({ id, name }) => {
          const active = (state.variantId ?? 'default') === id;
          return (
            <button
              key={id}
              type="button"
              aria-label={'Compare ' + name}
              aria-pressed={active}
              onPointerDown={(event) => {
                if (event.button === 0) {
                  event.stopPropagation();
                }
              }}
              onClick={() => dispatch({ type: 'select-variant', id })}
              onDoubleClick={onClose}
              style={{ maxWidth: variants.length > 2 ? 'clamp(6rem, 50cqh - 2.75rem, 18rem)' : '18rem' }}
              className="compare-option flex w-full min-w-0 cursor-pointer flex-col items-center gap-1 rounded-xl border bg-background p-1 @lg/stage:gap-2 @lg/stage:p-2 shadow-xs outline-none transition-colors hover:border-ring focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary"
            >
              <div
                data-preview-clip=""
                className={cn(
                  'relative aspect-square w-full overflow-hidden rounded-md',
                  surface === 'light'
                    ? 'bg-white'
                    : surface === 'dark'
                      ? 'bg-zinc-900'
                      : 'bg-checker-a bg-[conic-gradient(var(--color-checker-b)_25%,transparent_0_50%,var(--color-checker-b)_0_75%,transparent_0)] bg-size-[16px_16px]',
                )}
              >
                <div
                  className="absolute inset-[12%]"
                  style={{ transform: `translate(${panX}px,${panY}px) scale(${zoom})` }}
                >
                  <VariantArtwork state={state} check={check} engine={engine} id={id} size={384} />
                </div>
              </div>
              <span
                className={cn(
                  'max-w-full truncate text-xs font-medium @lg/stage:px-1 @lg/stage:py-0.5 @lg/stage:text-[13px]',
                  active && 'text-link',
                )}
              >
                {name}
              </span>
            </button>
          );
        })}
        {variants.length === 1 && (
          <p className="col-span-full rounded-md bg-background px-3 py-2 text-xs text-muted-foreground">
            Add a variant in the sidebar to compare it with Default.
          </p>
        )}
      </div>
    </div>
  );
}

const Sizes = [16, 32, 48, 64, 128];

// Downsample the already rendered Studio frame. This never requests a platform build.
export function ActualSizes({
  favicon,
  rulers,
  result,
  mono,
  standalone,
}: {
  favicon: boolean;
  rulers: boolean;
  result?: PreviewResult;
  mono?: Project;
  standalone: boolean;
}) {
  const [dark, setDark] = useState(false);
  const mask = useMonoMask(mono?.check ?? null, mono?.state.config);
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!result || mono || !strip.current) {
      return;
    }
    const source = strip.current
      .closest('[role="application"]')
      ?.querySelector<HTMLCanvasElement>('canvas[aria-label="Icon Preview"]');
    if (!source) {
      return;
    }
    for (const output of strip.current.querySelectorAll('canvas')) {
      const context = output.getContext('2d');
      if (!context) {
        continue;
      }
      context.imageSmoothingQuality = 'high';
      context.clearRect(0, 0, output.width, output.height);
      context.drawImage(source, 0, 0, output.width, output.height);
    }
  }, [result, mono, favicon]);
  if (favicon) {
    return (
      <div
        ref={strip}
        role="group"
        aria-label="16px Design Preview"
        className={cn(
          'pointer-events-none absolute right-3 flex items-center gap-1 rounded-lg border bg-background p-1 shadow-sm @max-[375px]/stage:p-0.5',
          rulers ? 'top-8' : 'top-3',
        )}
      >
        <span className="px-1 text-xs text-muted-foreground">16 px</span>
        {['bg-white', 'bg-neutral-900'].map((surface) => (
          <div key={surface} className={cn('rounded-md p-1.5 ring ring-border @max-[375px]/stage:p-1', surface)}>
            <div className="relative size-[16px]">
              {mask ? (
                <MonoIcon preview={mask} />
              ) : (
                <canvas
                  width={16}
                  height={16}
                  aria-label={surface === 'bg-white' ? 'Design on Light' : 'Design on Dark'}
                />
              )}
            </div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div
      ref={strip}
      role="group"
      aria-label="Actual Sizes"
      onPointerDown={(event) => event.stopPropagation()}
      className={cn(
        'size-strip absolute left-1/2 flex w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-xl border px-2 shadow-md',
        standalone ? 'top-1/2 -translate-y-1/2' : 'bottom-15',
        dark ? 'border-white/15 bg-neutral-900 text-neutral-100' : 'bg-white text-neutral-800',
      )}
    >
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto px-0.5 py-3 @md/stage:px-2 @md/stage:gap-4">
        {mono && !mask ? (
          <div className="relative h-38 w-52">
            <MonoPreview check={mono.check} config={mono.state.config} compact />
          </div>
        ) : (
          Sizes.map((size) => (
            <div key={size} className="flex shrink-0 flex-col items-center gap-2">
              <div style={{ width: size, height: size }} className="relative">
                {mask ? (
                  <MonoIcon preview={mask} />
                ) : (
                  <canvas width={size} height={size} aria-label={size + 'px Design Preview'} />
                )}
              </div>
              <span className="text-[11px] tabular-nums opacity-75">{size}px</span>
            </div>
          ))
        )}
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        className="shrink-0 text-inherit hover:bg-current/10 @max-md/stage:absolute @max-md/stage:top-2 @max-md/stage:left-2"
        onClick={() => setDark(!dark)}
        aria-label="Dark Surroundings"
        aria-pressed={dark}
        title="Dark Surroundings"
      >
        {dark ? <SunIcon /> : <MoonIcon />}
      </Button>
    </div>
  );
}
