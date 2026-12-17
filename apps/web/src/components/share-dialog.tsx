import { CheckIcon, DownloadIcon, FileJsonIcon, ImageIcon, LinkIcon, LoaderCircleIcon, CopyIcon } from 'lucide-react';
import { useEffect, useState } from 'react';

import { IconThumbnail } from '#components/icon-thumbnail';
import { Button } from '#components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import type { StudioEngine } from '#engine/studio-engine';
import { downloadFile } from '#studio/files';
import { shareSnapshot } from '#studio/share';
import type { StudioState } from '#studio/state';

interface ShareProps {
  readonly state: StudioState;
  readonly engine: StudioEngine;
}

async function renderPng({ engine, state }: ShareProps) {
  const { size, rgba } = await engine.renderThumbnail(state.config, state.files, 1024);
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Could not render the icon.');
  }
  context.putImageData(new ImageData(rgba, size, size), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

export function ShareDialog(
  props: ShareProps & { readonly open: boolean; readonly onOpenChange: (open: boolean) => void },
) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="gap-0 overflow-x-hidden p-0 sm:max-w-md">
        <ShareContent state={props.state} engine={props.engine} />
      </DialogContent>
    </Dialog>
  );
}

function ShareContent({ state, engine }: ShareProps) {
  const { config, files } = state;
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof shareSnapshot>>>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState<'idle' | 'link' | 'image' | 'rendering' | 'manual'>('idle');
  useEffect(() => {
    let active = true;
    void shareSnapshot({ config, files }, window.location.origin).then(
      (result) => {
        if (active) {
          setSnapshot(result);
        }
      },
      (error_: unknown) => {
        if (active) {
          setError(error_ instanceof Error ? error_.message : String(error_));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [config, files]);

  async function copyLink(url: string) {
    setError('');
    try {
      await navigator.clipboard.writeText(url);
      setStatus('link');
    } catch {
      setStatus('manual');
    }
  }

  async function copyImage() {
    setError('');
    setStatus('rendering');
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
        throw new Error('Image copying is unavailable.');
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': renderPng({ engine, state }) })]);
      setStatus('image');
    } catch {
      setStatus('idle');
      setError('Could not copy the image. Check clipboard access or download a PNG from Build.');
    }
  }

  const url = snapshot?.url;
  const busy = status === 'rendering';
  return (
    <>
      <DialogHeader className="min-w-0 flex-row items-center gap-3 border-b py-4 pr-12 pl-5">
        <IconThumbnail engine={engine} config={config} files={files} compact />
        <div className="min-w-0 space-y-1">
          <DialogTitle className="font-semibold">Share Project</DialogTitle>
          <DialogDescription className="truncate text-[13px]">{config.recipe.name || 'Untitled'}</DialogDescription>
        </div>
      </DialogHeader>
      <div className="min-w-0 space-y-4 p-5">
        {url ? (
          <div className="space-y-3">
            <p className="text-[13px] leading-5 text-muted-foreground">
              Anyone with the link can edit a copy of this project, including your unsaved changes. Later edits stay
              separate.
            </p>
            {status === 'manual' && (
              <label className="block space-y-2 text-xs">
                <span>Select and copy this link manually.</span>
                <Input readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
              </label>
            )}
            <Button className="w-full" disabled={busy} onClick={() => void copyLink(url)}>
              {status === 'link' ? <CheckIcon /> : <LinkIcon />}
              <span aria-live="polite">{status === 'link' ? 'Link Copied' : 'Copy Link'}</span>
            </Button>
          </div>
        ) : snapshot ? (
          <p className="text-[13px] leading-5 text-muted-foreground">
            {typeof CompressionStream === 'undefined'
              ? 'This browser cannot create links.'
              : 'This project is too large for a link.'}{' '}
            Share the editable file instead.
          </p>
        ) : (
          !error && (
            <p role="status" className="text-sm text-muted-foreground">
              Preparing link…
            </p>
          )
        )}
        <div className="divide-y overflow-hidden rounded-lg border">
          <Button
            className="h-auto w-full justify-start gap-3 rounded-none px-3 py-3 text-left"
            variant="ghost"
            disabled={!snapshot}
            onClick={() => snapshot && downloadFile('icon.json', snapshot.json, 'application/json')}
          >
            <FileJsonIcon className="text-muted-foreground" />
            <span className="grid flex-1 gap-0.5">
              Download Project
              <span className="text-xs font-normal text-muted-foreground">icon.json with artwork</span>
            </span>
            <DownloadIcon className="text-muted-foreground" />
          </Button>
          <Button
            className="h-auto w-full justify-start gap-3 rounded-none px-3 py-3 text-left"
            variant="ghost"
            disabled={busy}
            onClick={() => void copyImage()}
          >
            <ImageIcon className="text-muted-foreground" />
            <span className="grid flex-1 gap-0.5" aria-live="polite">
              {status === 'image' ? 'Image Copied' : busy ? 'Rendering…' : 'Copy Image'}
              <span className="text-xs font-normal text-muted-foreground">Default · 1024 × 1024 PNG</span>
            </span>
            {busy ? (
              <LoaderCircleIcon className="motion-safe:animate-spin" />
            ) : status === 'image' ? (
              <CheckIcon className="text-success" />
            ) : (
              <CopyIcon className="text-muted-foreground" />
            )}
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </>
  );
}
