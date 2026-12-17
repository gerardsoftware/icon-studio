// The export dialog: pick targets, build every platform's icons in the worker, and download the ZIP.

import { AllTargets, isTargetEnabled } from '@icon-studio/core/browser';
import type { IconConfigV1, TargetName } from '@icon-studio/core/browser';
import {
  CheckCircleIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  DownloadIcon,
  LoaderCircleIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';

import { numeric } from '#components/controls';
import { IconThumbnail } from '#components/icon-thumbnail';
import { TargetLabels } from '#components/platform-settings';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '#components/ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { Label } from '#components/ui/label';
import { ScrollArea } from '#components/ui/scroll-area';
import { assignmentLabels } from '#engine/assignments';
import type { ExportResult, PreviewTarget } from '#engine/protocol';
import type { StudioEngine } from '#engine/studio-engine';
import { downloadFile, formatBytes, getSlug } from '#studio/files';
import type { StudioState } from '#studio/state';

const TargetDetails: Readonly<Record<TargetName, string>> = {
  web: 'Favicons for browser tabs',
  pwa: 'Standard, maskable and Apple Touch',
  android: 'Adaptive and legacy launcher icons',
  ios: 'App icon set and .icon bundle',
  windows: 'Multi-size ICO',
  macos: 'ICNS and .icon bundle',
};

function getEnabledExportTargets(config: IconConfigV1): ReadonlySet<PreviewTarget> {
  const enabled = new Set<PreviewTarget>(AllTargets.filter((target) => isTargetEnabled(config, target)));
  if (config.output?.exports?.length) {
    enabled.add('custom');
  }
  return enabled;
}

type BuildState =
  | { readonly status: 'idle' }
  | { readonly status: 'building' }
  | { readonly status: 'done'; readonly result: ExportResult }
  | { readonly status: 'error'; readonly message: string };

export function ExportDialog(props: {
  readonly state: StudioState;
  readonly engine: StudioEngine;
  /** Open state lives with the caller, so a shortcut can open the dialog. */
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
}) {
  const { state, engine } = props;
  const [targets, setTargets] = useState<ReadonlySet<PreviewTarget>>(() => getEnabledExportTargets(state.config));
  const [build, setBuild] = useState<BuildState>({ status: 'idle' });
  const [wasOpen, setWasOpen] = useState(props.isOpen);
  const filename = getSlug(state.config.recipe.name) + '-icons.zip';
  const summary = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (build.status === 'error' || build.status === 'done') {
      summary.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [build]);
  const busy = build.status === 'building';
  const count = state.config.output?.exports?.length ?? 0;
  const options: ReadonlyArray<PreviewTarget> = count ? [...AllTargets, 'custom'] : AllTargets;
  const labels = { ...TargetLabels, custom: 'Custom' };
  const allSelected = targets.size === options.length;

  // Opening, from the button or a shortcut, picks the recipe's enabled targets; closing clears a finished build.
  if (props.isOpen !== wasOpen) {
    setWasOpen(props.isOpen);
    if (props.isOpen) {
      setTargets(getEnabledExportTargets(state.config));
    } else if (build.status !== 'building') {
      setBuild({ status: 'idle' });
    }
  }

  async function buildAndDownload() {
    setBuild({ status: 'building' });
    try {
      const config =
        count && !targets.has('custom')
          ? { ...state.config, output: { ...state.config.output, exports: [] } }
          : state.config;
      const result = await engine.buildExportZip(
        config,
        state.files,
        [...targets].filter((target) => target !== 'custom'),
      );
      downloadFile(filename, result.zip, 'application/zip');
      setBuild({ status: 'done', result });
    } catch (error: unknown) {
      setBuild({ status: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  }

  function select(next: ReadonlySet<PreviewTarget>) {
    setTargets(next);
    setBuild({ status: 'idle' });
  }

  return (
    <Dialog open={props.isOpen} onOpenChange={props.onOpenChange}>
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="flex-row items-center gap-3 border-b py-4 pr-12 pl-5">
          <IconThumbnail engine={engine} config={state.config} files={state.files} compact />
          <div className="min-w-0 space-y-1">
            <DialogTitle className="font-semibold">Export Icons</DialogTitle>
            <DialogDescription className="truncate text-[13px]" title={filename}>
              {filename}
            </DialogDescription>
          </div>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pt-3 pb-5 sm:px-5">
          <div className="relative">
            <fieldset className="min-w-0">
              <legend className="sr-only">Platforms</legend>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Platforms</h3>
                <Button
                  variant="ghost"
                  size="sm"
                  className="-mr-2 text-link"
                  disabled={busy}
                  onClick={() => select(new Set(allSelected ? [] : options))}
                >
                  {allSelected ? 'Clear All' : 'Select All'}
                </Button>
              </div>
              <div className="divide-y overflow-hidden rounded-lg border">
                {options.map((target) => (
                  <Label
                    key={target}
                    className="cursor-pointer gap-3 px-3 py-2.5 transition-colors hover:bg-accent has-disabled:cursor-wait"
                  >
                    <Checkbox
                      disabled={busy}
                      checked={targets.has(target)}
                      aria-label={labels[target]}
                      onCheckedChange={(checked) => {
                        const next = new Set(targets);
                        if (checked === true) {
                          next.add(target);
                        } else {
                          next.delete(target);
                        }
                        select(next);
                      }}
                      className="data-checked:bg-primary data-checked:text-primary-foreground data-checked:ring-primary"
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-5 sm:flex-row sm:items-center sm:gap-3">
                      <span className="sm:w-20 sm:shrink-0">{labels[target]}</span>
                      <span className="min-w-0 text-xs font-normal text-muted-foreground sm:text-[13px]">
                        {target === 'custom'
                          ? count + (count === 1 ? ' custom file' : ' custom files')
                          : target === 'pwa' && state.config.targets?.pwa?.manifest
                            ? 'Icons, Apple Touch and web manifest'
                            : TargetDetails[target]}
                        <span className="block truncate text-xs text-foreground empty:hidden">
                          {assignmentLabels(state.config, target).join(', ')}
                        </span>
                      </span>
                    </span>
                  </Label>
                ))}
              </div>
            </fieldset>
            {/* Keep the footer stationary while the scrollable area gains the result. */}
            {(build.status === 'done' || build.status === 'error') && (
              <div
                ref={summary}
                className="absolute inset-x-0 top-full pt-4 pb-5 transition-opacity duration-140 ease-(--studio-ease-out) starting:opacity-0"
                data-slot="export-summary"
              >
                {build.status === 'error' ? (
                  <Alert variant="destructive">
                    <CircleAlertIcon aria-hidden="true" />
                    <AlertDescription className="wrap-anywhere">{build.message}</AlertDescription>
                  </Alert>
                ) : (
                  <ManifestSummary result={build.result} />
                )}
              </div>
            )}
          </div>
        </div>
        <DialogFooter className="shrink-0 flex-row items-center justify-between bg-muted/30 px-4 py-3 sm:justify-between sm:px-5">
          <span role="status" className="text-[13px] text-muted-foreground tabular-nums">
            {targets.size} of {options.length} selected
          </span>
          <Button
            disabled={targets.size === 0 || busy}
            aria-busy={busy}
            className="aria-busy:disabled:opacity-100"
            onClick={buildAndDownload}
          >
            <span className="grid place-items-center" aria-live="polite">
              <span className="action-state" aria-hidden={busy}>
                <DownloadIcon aria-hidden="true" />
                Download ZIP
              </span>
              <span className="action-state" aria-hidden={!busy}>
                <LoaderCircleIcon aria-hidden="true" className={busy ? 'motion-safe:animate-spin' : undefined} />
                Building…
              </span>
            </span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ManifestSummary({ result }: { readonly result: ExportResult }) {
  const compatibility = result.manifest.appleIconCompatibility;
  return (
    <section aria-label="Build Summary" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
        <CheckCircleIcon aria-hidden="true" className="size-4 text-success" />
        <span className="font-medium">ZIP Ready</span>
        <span className="text-muted-foreground">
          {result.files.length} {result.files.length === 1 ? 'file' : 'files'} · {formatBytes(result.zip.byteLength)}
          {compatibility && ` · Xcode ${compatibility.xcode === 'xcode-27+' ? '27+' : '26+'}`}
        </span>
      </div>
      {result.warnings.length > 0 && (
        <ul className="flex flex-col gap-1">
          {result.warnings.map((warning) => (
            <li key={warning}>
              <Alert className="border-warning/30 bg-warning/10 text-warning">
                <TriangleAlertIcon aria-hidden="true" />
                <AlertDescription className="text-xs text-warning">{warning}</AlertDescription>
              </Alert>
            </li>
          ))}
        </ul>
      )}
      <Collapsible>
        <CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronRightIcon aria-hidden="true" className="size-3.5 group-aria-expanded:rotate-90" />
          Included Files
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ScrollArea className="mt-2 h-52 rounded-lg border">
            <ul className={numeric}>
              {result.files.map((file) => (
                <li key={file.path} className="flex justify-between gap-3 border-b px-2.5 py-1.5 last:border-b-0">
                  <span className="truncate text-foreground">{file.path}</span>
                  <span className="shrink-0 text-muted-foreground">{formatBytes(file.bytes)}</span>
                </li>
              ))}
            </ul>
          </ScrollArea>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
