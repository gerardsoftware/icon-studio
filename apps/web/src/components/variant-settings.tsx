import {
  getAndroidMonochrome,
  getContainedSvgSize,
  encodeBase64,
  ensureSvgDimensions,
} from '@icon-studio/core/browser';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BlendIcon,
  CheckIcon,
  CopyIcon,
  EllipsisIcon,
  MoonIcon,
  PencilIcon,
  PlusIcon,
  SquareDashedIcon,
  Trash2Icon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch } from 'react';

import { Section } from '#components/controls';
import { MaxArtworkSize } from '#engine/protocol';
import { PencilCanvas } from '#components/pencil-canvas';
import { getPreviewSize } from '#studio/hooks';
import type { PreviewResult } from '#engine/protocol';
import { IconThumbnail } from '#components/icon-thumbnail';
import { layerMenuItem, menuSurface, ActionSeparator } from '#components/layer-menu';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import type { StudioEngine } from '#engine/studio-engine';
import { cn } from '#lib/utils';
import { getVariantConfig } from '#studio/state';
import {
  composeAndroidViewport,
  maskLauncherPreview,
  getAndroidPreviewLayerSize,
  ThemedBackground,
  ThemedForeground,
} from '#engine/android-preview';
import { hasMonoSource } from '#studio/mono';
import { hasMono } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';
import type { RecipeCheck } from '#studio/validation';

interface VariantProps {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly engine: StudioEngine;
  readonly check: RecipeCheck | null;
}

const presets = [
  ['new', 'New Variant', PlusIcon],
  ['dark', 'Dark', MoonIcon],
  ['monochrome', 'Monochrome', BlendIcon],
  ['transparent', 'Transparent', SquareDashedIcon],
  ['duplicate', 'Duplicate Variant', CopyIcon],
] as const;

export function variantList(state: StudioState) {
  return [
    { id: 'default', name: 'Default' },
    ...Object.entries(state.config.variants ?? {}).map(([id, variant]) => ({ id, name: variant.name })),
  ];
}

export function VariantArtwork({
  state,
  engine,
  check,
  id,
  size = 64,
}: Omit<VariantProps, 'dispatch'> & { id: string; size?: number }) {
  const item = state.config.variants?.[id];
  const config = useMemo(() => getVariantConfig(state.config, id), [state.config, id]);
  // Debounce thumbnail work while dragging. Keep the last complete frame until its replacement is ready.
  const [frame, setFrame] = useState(config);
  useEffect(() => {
    if (frame.recipe === config.recipe && frame.layerGroups === config.layerGroups && frame.assets === config.assets) {
      return;
    }
    const timer = window.setTimeout(() => setFrame(config), 120);
    return () => window.clearTimeout(timer);
  }, [config, frame]);
  if (item?.type === 'monochrome') {
    return (
      <MonoPreview
        check={check}
        compact
        config={{ ...state.config, variants: undefined, androidThemed: 'logo', monoLayers: item.monoLayers ?? [] }}
      />
    );
  }
  return (
    <IconThumbnail engine={engine} files={state.files} config={frame} size={size} className="size-full rounded-none" />
  );
}

export function VariantsSection(props: VariantProps) {
  const { state, dispatch } = props;
  const [open, setOpen] = useState(true);
  const [renaming, rename] = useState<string>();
  const selected = state.variantId ?? 'default';
  const list = variantList(state);
  const active = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = active.current;
    if (row && open) {
      row.scrollIntoView({ block: 'nearest' });
    }
  }, [selected, open]);
  return (
    <Section
      title="Variants"
      open={open}
      onOpenChange={setOpen}
      action={
        <Menu>
          <MenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Add Variant" title="Add Variant" />}>
            <PlusIcon />
          </MenuTrigger>
          <MenuContent align="end" className={menuSurface} sideOffset={4}>
            {presets.map(([preset, label, Icon]) => (
              <MenuItem
                className={layerMenuItem}
                key={preset}
                onSelect={() => {
                  setOpen(true);
                  dispatch({ type: 'add-variant', preset });
                }}
              >
                <Icon />
                {label}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      }
    >
      <div className="-mx-1 -my-1 max-h-60 space-y-0.5 overflow-y-auto px-1 py-1">
        {list.map(({ id, name }, index) => {
          const current = id === selected;
          const finish = (value: string) => {
            rename(undefined);
            if (value.trim() && value.trim() !== name) {
              dispatch({ type: 'rename-variant', id, name: value });
            }
          };
          return (
            <div
              key={id}
              ref={current ? active : undefined}
              className={cn(
                'group/variant flex min-h-8 items-center gap-1 rounded-md pr-1',
                current ? 'bg-primary/10 text-link' : 'hover:bg-accent',
              )}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={'Select ' + name + ' Variant'}
                aria-pressed={current}
                onClick={() => dispatch({ type: 'select-variant', id })}
                onDoubleClick={() => {
                  if (index) {
                    rename(id);
                  }
                }}
              >
                <span className="relative size-5 shrink-0 overflow-hidden rounded-[5px] bg-checker-a bg-[conic-gradient(var(--color-checker-b)_25%,transparent_0_50%,var(--color-checker-b)_0_75%,transparent_0)] bg-size-[8px_8px]">
                  <VariantArtwork {...props} id={id} />
                </span>
                {renaming !== id && <span className="min-w-0 flex-1 truncate">{name}</span>}
              </button>
              {renaming === id ? (
                <Input
                  aria-label="Variant Name"
                  defaultValue={name}
                  maxLength={100}
                  className="h-7 min-w-0 flex-[5]"
                  ref={(element) => {
                    element?.focus();
                    element?.select();
                  }}
                  onBlur={(event) => finish(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.currentTarget.value = name;
                      event.currentTarget.blur();
                    }
                    if (event.key === 'Enter') {
                      event.currentTarget.blur();
                    }
                  }}
                />
              ) : (
                <>
                  {current && <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />}
                  {index > 0 ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={name + ' Variant Actions'}
                            className="text-muted-foreground group-hover/variant:text-foreground"
                          />
                        }
                      >
                        <EllipsisIcon />
                      </MenuTrigger>
                      <MenuContent align="end" className={menuSurface} sideOffset={4}>
                        <MenuItem className={layerMenuItem} onSelect={() => rename(id)}>
                          <PencilIcon />
                          Rename
                        </MenuItem>
                        <MenuItem
                          className={layerMenuItem}
                          onSelect={() => dispatch({ type: 'add-variant', preset: 'duplicate', source: id })}
                        >
                          <CopyIcon />
                          Duplicate
                        </MenuItem>
                        <ActionSeparator />
                        <MenuItem
                          className={layerMenuItem}
                          disabled={index === 1}
                          onSelect={() => dispatch({ type: 'move-variant', id, to: index - 2 })}
                        >
                          <ArrowUpIcon />
                          Move Up
                        </MenuItem>
                        <MenuItem
                          className={layerMenuItem}
                          disabled={index === list.length - 1}
                          onSelect={() => dispatch({ type: 'move-variant', id, to: index })}
                        >
                          <ArrowDownIcon />
                          Move Down
                        </MenuItem>
                        <ActionSeparator />
                        <MenuItem
                          className={cn(layerMenuItem, 'text-destructive')}
                          onSelect={() => dispatch({ type: 'delete-variant', id })}
                        >
                          <Trash2Icon />
                          Delete Variant
                        </MenuItem>
                      </MenuContent>
                    </Menu>
                  ) : (
                    <span className="w-6.5" />
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

export function useMonoMask(check: RecipeCheck | null, config?: StudioState['config']) {
  return useMemo(() => {
    if (!check?.ok || !config) {
      return null;
    }
    // Reuse validated artwork during slider drags instead of waiting for the validation debounce.
    const previewConfig = hasMono(config)
      ? config
      : { ...config, androidThemed: 'logo' as const, monoLayers: config.monoLayers ?? [] };
    const { svg, scale, source } = getAndroidMonochrome({
      ...check.resolved,
      variants: undefined,
      config: { ...previewConfig, variants: undefined },
    });
    if (!svg) {
      return null;
    }
    const encoded = encodeBase64(new TextEncoder().encode(ensureSvgDimensions(svg)));
    return {
      url: `data:image/svg+xml;base64,${encoded}`,
      ...(source === 'asset' ? getContainedSvgSize(svg, scale) : { width: scale, height: scale }),
    };
  }, [check, config]);
}

export function MonoIcon({ preview }: { preview: NonNullable<ReturnType<typeof useMonoMask>> }) {
  const span = getAndroidPreviewLayerSize(100);
  return (
    <div
      role="img"
      aria-label="Mono Preview"
      className="size-full rounded-[30%]"
      style={{ backgroundColor: `rgb(${ThemedBackground.join(' ')})` }}
    >
      <div
        className="size-full rounded-[inherit] mask-center mask-no-repeat"
        style={{
          maskImage: `url(${preview.url})`,
          maskSize: `${span * preview.width}% ${span * preview.height}%`,
          backgroundColor: `rgb(${ThemedForeground.join(' ')})`,
        }}
      />
    </div>
  );
}

/** Use the same launcher palette and crop as Build. Thumbnails keep the lightweight CSS mask. */
function MonoSurface({
  preview,
  size,
  engine,
}: {
  engine: StudioEngine;
  preview: NonNullable<ReturnType<typeof useMonoMask>>;
  size: number;
}) {
  const [result, setResult] = useState<PreviewResult | null>();
  // A slow paint can span several pointer moves. Only submit the latest one next.
  const latest = useRef<(() => Promise<void>) | null>(null);
  const painting = useRef(false);
  useEffect(() => {
    latest.current = async () => {
      const span = getAndroidPreviewLayerSize(size);
      const width = span * preview.width;
      const height = span * preview.height;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><image x="${(size - width) / 2}" y="${(size - height) / 2}" width="${width}" height="${height}" preserveAspectRatio="none" href="${preview.url}"/></svg>`;
      const { rgba: data } = await engine.paintArtwork(svg, size);
      if (latest.current) {
        const rgba = composeAndroidViewport(data, size, size);
        maskLauncherPreview(rgba, size);
        setResult({ rgba, size, durationMs: 0, cached: false, warnings: [] });
      }
    };
    async function drain() {
      if (painting.current) {
        return;
      }
      painting.current = true;
      while (latest.current) {
        const paint = latest.current;
        try {
          await paint();
        } catch {
          if (latest.current === paint) {
            setResult(null);
          }
        }
        if (latest.current === paint) {
          latest.current = null;
        }
      }
      painting.current = false;
    }
    void drain();
    return () => {
      latest.current = null;
    };
  }, [preview, engine, size]);
  return result ? (
    <PencilCanvas result={result} className="absolute inset-0 size-full" label="Mono Preview" />
  ) : (
    <span role="status">{result === null ? 'Unable to render monochrome artwork' : 'Rendering…'}</span>
  );
}

export function MonoPreview({
  check,
  config,
  compact,
  backingSize,
  engine,
}: {
  readonly engine?: StudioEngine;
  readonly backingSize?: number;
  readonly compact?: boolean;
  readonly check: RecipeCheck | null;
  readonly config: StudioState['config'];
}) {
  const preview = useMonoMask(check, config);
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center text-center text-xs text-muted-foreground">
      {preview ? (
        <>
          {backingSize && engine ? (
            <MonoSurface
              engine={engine}
              preview={preview}
              size={Math.min(MaxArtworkSize, getPreviewSize(backingSize))}
            />
          ) : (
            <MonoIcon preview={preview} />
          )}
          {!compact && (
            <span className="absolute top-full mt-2 whitespace-nowrap">
              {hasMono(config) ? 'Sample Launcher Colors' : 'Export via Build → Android'}
            </span>
          )}
        </>
      ) : compact ? (
        <span className="size-full rounded-[25%] border border-dashed border-muted-foreground/50" />
      ) : (
        <p className={compact ? 'max-w-full text-[10px]' : 'max-w-64'}>
          {!check
            ? 'Loading preview…'
            : !check.ok
              ? check.message
              : hasMonoSource(config)
                ? 'Show at least one layer to preview the monochrome icon.'
                : 'Add a layer to preview Mono.'}
        </p>
      )}
    </div>
  );
}
