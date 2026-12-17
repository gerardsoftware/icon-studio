import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover';
import { CheckIcon, CopyIcon, DownloadIcon, InfoIcon, LoaderIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { IconButton } from '#components/controls';
import { TargetLabels } from '#components/platform-settings';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardFooter } from '#components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { previewPath } from '#engine/platform-layout';
import { cn } from '#lib/utils';
import { downloadBlob } from '#studio/files';
import type { PreviewTile } from '#studio/hooks';
import { copyRender, renderFilename } from '#studio/preview-actions';

const checkered =
  'bg-checker-a bg-[conic-gradient(var(--color-checker-b)_25%,transparent_0_50%,var(--color-checker-b)_0_75%,transparent_0)] bg-size-[16px_16px]';

export function PlatformTileCard({
  tile,
  directory,
  highlighted,
  surface = 'checker',
  onError,
}: {
  readonly tile: PreviewTile;
  readonly directory: string | undefined;
  readonly highlighted: boolean;
  readonly surface?: 'checker' | 'light' | 'dark';
  readonly onError: (message: string) => void;
}) {
  const [choice, setChoice] = useState('');
  const options = tile.images.map((file) => ({
    value: [file.path, file.size, file.detail].join('/'),
    label: file.detail ? `${file.size}px · ${file.detail}` : `${file.size}px`,
    file,
  }));
  const current = options.find((option) => option.value === choice) ?? options[0];
  const ref = useRef<HTMLImageElement>(null);
  const file = current?.file;
  const image = file?.image;
  const [displayed, setDisplayed] = useState<Blob>();
  const [copied, setCopied] = useState<Blob>();
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = window.setTimeout(() => setCopied(undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  useLayoutEffect(() => {
    if (!ref.current || !image) {
      return;
    }
    const url = URL.createObjectURL(image);
    const element = ref.current;
    // The first image can load directly. Keep previous pixels until a replacement decodes.
    let active = true;
    const loaded = () => {
      if (element.src === url) {
        setDisplayed(image);
      }
    };
    element.addEventListener('load', loaded);
    if (!element.hasAttribute('src')) {
      element.src = url;
    } else {
      const replacement = new Image();
      replacement.src = url;
      // If decode isn't available for a file type, fall back to the browser's normal loader.
      void replacement
        .decode()
        .catch(() => undefined)
        .then(() => {
          if (active) {
            element.src = url;
          }
        });
    }
    return () => {
      active = false;
      element.removeEventListener('load', loaded);
      URL.revokeObjectURL(url);
    };
  }, [image]);
  const path = previewPath(tile, current?.file.path ?? '', directory);
  const size = current?.file.size;
  const loading = tile.status === 'rendering';
  const ready = !tile.status && image && displayed === image;
  const name = file && renderFilename(file);
  const label = (tile.group === 'custom' ? 'Custom' : TargetLabels[tile.group]) + ' ' + tile.label;
  const description = tile.simulation ? 'Launcher simulation' : tile.group === 'custom' ? path : path.split('/').at(-1);
  const note =
    tile.note ??
    (tile.id === 'favicon-ico' || tile.group === 'macos' || tile.group === 'windows'
      ? 'Copy or download the selected size as a PNG. Use Export for the full icon file.'
      : undefined);
  const isCopied = copied !== undefined && copied === image;

  async function copy() {
    if (!ready || !file || !ref.current) {
      return;
    }
    try {
      await copyRender(file, ref.current);
      setCopied(file.image);
    } catch {
      onError('Could not copy ' + label + '. Allow clipboard access or download this render.');
    }
  }
  return (
    <Card
      size="sm"
      aria-busy={loading}
      className={cn(
        'min-w-0 gap-2 outline-2 outline-offset-2 motion-safe:transition-[outline-color] motion-safe:duration-200',
        highlighted ? 'outline-primary' : 'outline-transparent',
      )}
    >
      <CardContent>
        <div
          className={cn(
            surface === 'dark' ? 'bg-zinc-950' : surface === 'light' ? 'bg-white' : checkered,
            'relative flex aspect-square items-center justify-center rounded-lg',
          )}
        >
          {image && (
            <img
              ref={ref}
              alt={loading ? '' : tile.simulation ? tile.label : path}
              title={tile.simulation ? tile.label : path}
              className="size-[72%] object-contain"
              style={{ maxWidth: size, maxHeight: size }}
            />
          )}
          {loading && (
            <span
              className={cn(
                'render-indicator absolute flex items-center gap-1.5 rounded-full bg-background px-2.5 py-1 text-xs shadow-sm',
                image && 'right-1.5 bottom-1.5',
              )}
            >
              <LoaderIcon aria-hidden="true" className="size-3 motion-safe:animate-spin" />
              {image ? 'Updating' : 'Rendering'}
            </span>
          )}
          {tile.status === 'error' && (
            <span className="absolute rounded-md bg-background px-2 py-1 text-xs text-destructive">
              Preview unavailable
            </span>
          )}
        </div>
      </CardContent>
      <CardFooter className="@container flex-col items-stretch gap-2.5">
        <div className="min-w-0">
          <div className="flex h-5 items-center gap-1">
            <span className="shrink-0 text-[13px] font-medium">{tile.label}</span>
            {note && (
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={label + ' Details'}
                      className="text-muted-foreground hover:text-foreground"
                    />
                  }
                >
                  <InfoIcon className="size-3.5" aria-hidden="true" />
                </PopoverTrigger>
                <PopoverContent
                  side="top"
                  sideOffset={6}
                  className="z-50 w-56 max-w-[calc(100vw-2rem)] rounded-lg border bg-popover p-3 text-xs leading-relaxed text-popover-foreground shadow-md"
                >
                  <PopoverTitle className="sr-only">{label}</PopoverTitle>
                  {note}
                </PopoverContent>
              </Popover>
            )}
            {tile.variantName && (
              <span className="ml-auto truncate text-xs text-muted-foreground" title={tile.variantName}>
                {tile.variantName}
              </span>
            )}
          </div>
          <div className="mt-0.5 h-4 truncate text-xs text-muted-foreground" title={tile.simulation ? undefined : path}>
            {description ||
              (loading && <span className="inline-block h-3 w-2/3 rounded bg-border motion-safe:animate-pulse" />)}
          </div>
        </div>
        <div className="flex h-7 items-center justify-between gap-1">
          {current && options.length > 1 ? (
            <Select items={options} value={current.value} onValueChange={(value) => setChoice(value ?? '')}>
              <SelectTrigger
                size="sm"
                aria-label={label + ' Size'}
                className={cn('min-w-0 gap-1 tabular-nums data-[size=sm]:px-1.5', file?.detail ? 'w-28' : 'w-20')}
              >
                <SelectValue>
                  {file?.detail ? (
                    <>
                      {size}
                      <span className="hidden @[10rem]:inline">px ·</span> {file.detail}
                    </>
                  ) : (
                    current.label
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-xs text-muted-foreground tabular-nums">
              {image?.type === 'image/svg+xml' ? 'Vector' : current?.label}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-1">
            <IconButton label={isCopied ? 'Copied' : 'Copy ' + label} disabled={!ready} onClick={() => void copy()}>
              {isCopied ? <CheckIcon className="text-success" aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
            </IconButton>
            <span className="sr-only" role="status">
              {isCopied && label + ' copied'}
            </span>
            <IconButton
              label={'Download ' + (name ?? label)}
              disabled={!ready}
              onClick={() => {
                if (ready && image && name) {
                  downloadBlob(name, image);
                }
              }}
            >
              <DownloadIcon aria-hidden="true" />
            </IconButton>
          </div>
        </div>
      </CardFooter>
    </Card>
  );
}
