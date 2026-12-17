import { ensureSvgNamespace } from '@icon-studio/core/browser';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@ui-sdk/react/menu';
import { DownloadIcon, EllipsisIcon, LayersIcon, PencilIcon, PlusIcon, ReplaceIcon, Trash2Icon } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Dispatch } from 'react';

import { Section } from '#components/controls';
import { ActionSeparator, layerMenuItem, menuSurface } from '#components/layer-menu';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Input } from '#components/ui/input';
import { assetArtwork, assetParts, canInsert, renameAsset, usageCount } from '#studio/assets';
import type { StudioAsset } from '#studio/assets';
import { downloadFile, formatBytes, ImageAccept, pickFiles, readUpload } from '#studio/files';
import { rangeIndices } from '#studio/groups';
import { deconstruct } from '#studio/optimize';
import { artworkBytes, assetPath } from '#studio/recipe-export';
import { replaceAsset } from '#studio/replace-asset';
import { isLocked } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

interface Editor {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly onError: (message: string) => void;
}

export function AssetsSection({ assets, ...props }: Editor & { readonly assets: ReadonlyMap<string, StudioAsset> }) {
  return (
    <Section title="Assets">
      {assets.size ? (
        <div className="-mx-2 flex flex-col gap-1">
          {Array.from(assets.values(), (asset) => (
            <AssetRow key={asset.name} asset={asset} {...props} />
          ))}
        </div>
      ) : (
        <p className="text-xs leading-relaxed text-muted-foreground">
          Choose <strong className="font-medium text-foreground">Use as Asset</strong> in a layer or group menu to reuse
          its artwork.
        </p>
      )}
    </Section>
  );
}

function AssetRow({ asset, state, dispatch, onError }: Editor & { readonly asset: StudioAsset }) {
  const [dialog, setDialog] = useState<'inspect' | 'rename' | 'convert'>();
  const [draft, setDraft] = useState(asset.name);
  const [error, setError] = useState('');
  const uses = usageCount(asset);
  const count = uses ? uses + (uses === 1 ? ' use' : ' uses') : 'Unused';
  const locked = asset.instances.some((range) => rangeIndices(range).some((i) => isLocked(state, i)));
  const { name, source } = asset;
  const { url, type, bytes, path, svg } = useMemo(() => {
    const artwork = assetArtwork(state.files, source);
    const { type, bytes } = artworkBytes(name, artwork);
    const path = assetPath(
      name,
      type === 'image/svg+xml' ? 'svg' : type === 'image/png' ? 'png' : 'jpg',
      new Set(),
    ).slice('assets/'.length);
    const url = artwork.svg
      ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(ensureSvgNamespace(artwork.svg))
      : artwork.src;
    return { url, type, bytes, path, svg: artwork.svg };
  }, [state.files, source, name]);
  const placed = !!asset.instances.length;
  const partCount = useMemo(() => (placed ? undefined : assetParts(svg)?.length), [placed, svg]);
  const download = () => downloadFile(path, bytes, type);
  function report(reason: unknown) {
    onError(reason instanceof Error ? reason.message : 'Could not update this asset.');
  }
  async function replace() {
    try {
      const [file] = await pickFiles(ImageAccept, false);
      if (!file) {
        return;
      }
      const changes = await replaceAsset(state, asset, await readUpload(file));
      dispatch({ type: 'edit-assets', before: state.config, changes });
    } catch (error_) {
      report(error_);
    }
  }
  function convert() {
    try {
      dispatch({ type: 'edit-assets', before: state.config, changes: deconstruct(state, asset) });
    } catch (error_) {
      report(error_);
    }
    setDialog(undefined);
  }
  const checkers =
    'grid place-items-center overflow-hidden rounded-md border bg-[conic-gradient(var(--muted)_25%,var(--background)_0_50%,var(--muted)_0_75%,var(--background)_0)] bg-size-[12px_12px]';
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-md px-2 hover:bg-muted has-aria-expanded:bg-muted">
      <Button
        variant="ghost"
        className="h-auto min-w-0 flex-1 justify-start gap-2.5 px-0 py-1.5 font-normal hover:bg-transparent"
        aria-label={'Inspect ' + name}
        onClick={() => setDialog('inspect')}
      >
        <span className={checkers + ' size-9 shrink-0 p-1'}>
          <img className="size-7 object-contain" alt="" src={url} />
        </span>
        <span className="min-w-0 text-left">
          <span className="block truncate text-[13px] font-medium" title={name}>
            {name}
          </span>
          <span className="block text-xs text-muted-foreground">{count}</span>
        </span>
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={'Actions for asset ' + name}
              className="text-muted-foreground hover:text-foreground"
            />
          }
        >
          <EllipsisIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuContent align="end" sideOffset={4} className={menuSurface}>
          <MenuItem
            className={layerMenuItem}
            disabled={state.design === 'mono' || !canInsert(state.config, asset, partCount)}
            onSelect={() => dispatch({ type: 'insert-asset', asset })}
          >
            <PlusIcon />
            Insert as Layer
          </MenuItem>
          <MenuItem className={layerMenuItem} disabled={locked} onSelect={() => void replace()}>
            <ReplaceIcon />
            Replace Source
          </MenuItem>
          <MenuItem
            className={layerMenuItem}
            onSelect={() => {
              setDraft(name);
              setError('');
              setDialog('rename');
            }}
          >
            <PencilIcon />
            Rename
          </MenuItem>
          <MenuItem className={layerMenuItem} onSelect={download}>
            <DownloadIcon />
            Download
          </MenuItem>
          <ActionSeparator />
          <MenuItem
            className={layerMenuItem}
            disabled={locked || !asset.instances.length || !!asset.otherUses || type !== 'image/svg+xml'}
            onSelect={() => setDialog('convert')}
          >
            <LayersIcon />
            Deconstruct
          </MenuItem>
          <MenuItem
            className={layerMenuItem + ' text-destructive'}
            disabled={uses > 0}
            onSelect={() => dispatch({ type: 'delete-asset', asset })}
          >
            <Trash2Icon />
            Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      <Dialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) {
            setDialog(undefined);
          }
        }}
      >
        <DialogContent className="sm:max-w-sm">
          {dialog === 'rename' ? (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  const config = renameAsset(state.config, asset, draft.trim());
                  dispatch({ type: 'edit-assets', before: state.config, changes: { config } });
                  setDialog(undefined);
                } catch (error_) {
                  setError(error_ instanceof Error ? error_.message : 'Invalid asset name.');
                }
              }}
            >
              <DialogHeader>
                <DialogTitle>Rename Asset</DialogTitle>
                <DialogDescription>Changes the asset name in icon.json and linked filenames.</DialogDescription>
              </DialogHeader>
              <Input
                aria-label="Asset Name"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onFocus={(event) => event.currentTarget.select()}
              />
              {error && (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}
              <DialogFooter>
                <Button variant="outline" type="button" onClick={() => setDialog(undefined)}>
                  Cancel
                </Button>
                <Button type="submit">Rename</Button>
              </DialogFooter>
            </form>
          ) : dialog === 'convert' ? (
            <>
              <DialogHeader>
                <DialogTitle>Deconstruct Asset?</DialogTitle>
                <DialogDescription className="wrap-anywhere">
                  Convert {uses === 1 ? 'the only use' : 'all ' + uses + ' uses'} of “{name}” to editable layers and
                  remove it from Assets. To keep the asset, choose Deconstruct in the layer menu instead.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setDialog(undefined)}>
                  Cancel
                </Button>
                <Button onClick={convert}>Deconstruct</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle className="truncate pr-6">{name}</DialogTitle>
                <DialogDescription>
                  {count} · {type === 'image/svg+xml' ? 'SVG' : type.slice(6).toUpperCase()} ·{' '}
                  {formatBytes(bytes.length)}
                </DialogDescription>
              </DialogHeader>
              <div className={checkers + ' aspect-square p-6'}>
                <img className="size-full min-h-0 min-w-0 object-contain" alt={name} src={url} />
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={download}>
                  <DownloadIcon />
                  Download
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
