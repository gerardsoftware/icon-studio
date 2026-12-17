import { IconDocumentVersion } from '@icon-studio/core/browser';
import type { ValidationReport } from '@icon-studio/core/browser';
import {
  CheckIcon,
  ClipboardIcon,
  DownloadIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  LoaderIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import { RecipeTools } from '#components/recipe-tools';
import { Section, Segmented, SwitchField, numeric } from '#components/controls';
import { IconThumbnail } from '#components/icon-thumbnail';
import { TargetLabels } from '#components/platform-settings';
import { Alert, AlertDescription, AlertTitle } from '#components/ui/alert';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import { ScrollArea } from '#components/ui/scroll-area';
import type { StudioEngine } from '#engine/studio-engine';
import { cn } from '#lib/utils';
import { downloadFile, getSlug } from '#studio/files';
import { recipeZip } from '#studio/recipe-export';
import type { AssetMode, planRecipeExport } from '#studio/recipe-export';
import type { StudioState } from '#studio/state';
import type { RecipeCheck } from '#studio/validation';

export function RecipeSidebar({
  state,
  engine,
  check,
  output,
  onAssetModeChange,
  onSchemaChange,
  onError,
}: {
  readonly state: StudioState;
  readonly onSchemaChange: (enabled: boolean) => void;
  readonly engine: StudioEngine;
  readonly check: RecipeCheck | null;
  readonly output: ReturnType<typeof planRecipeExport>;
  readonly onAssetModeChange: (mode: AssetMode) => void;
  readonly onError: (message: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const name = state.config.recipe.name?.trim() || 'Untitled Icon';
  const linked = output.files.size > 0;
  const [copied, setCopied] = useState<string>();
  const isCopied = copied === output.text;
  const [downloading, setDownloading] = useState(false);
  useEffect(() => {
    if (copied) {
      const timer = window.setTimeout(() => setCopied(undefined), 1200);
      return () => window.clearTimeout(timer);
    }
  }, [copied]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(output.text);
      setCopied(output.text);
    } catch {
      onError('Could not copy icon.json. Allow clipboard access or download the recipe.');
    }
  }

  async function download() {
    if (!output.zip) {
      downloadFile('icon.json', output.text, 'application/json');
      return;
    }
    setDownloading(true);
    try {
      downloadFile(getSlug(name) + '-recipe.zip', await recipeZip(output), 'application/zip');
    } catch {
      onError('Could not package the recipe. Check the image files and try again.');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <aside
      aria-label="Project Validation"
      className="flex min-h-0 min-w-0 shrink-0 flex-col border-b bg-sidebar text-[13px] @max-3xl:max-h-[68%] @3xl:w-80 @3xl:border-r @3xl:border-b-0"
    >
      <div className="relative flex shrink-0 items-center gap-3 border-b px-4 py-3 @max-3xl:border-none">
        <IconThumbnail engine={engine} config={state.config} files={state.files} compact />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold" title={name}>
            {name}
          </h2>
          <p className="text-xs text-muted-foreground">Recipe v{IconDocumentVersion}</p>
        </div>
        <div role="status">
          {!check ? (
            <Badge variant="secondary">
              <LoaderIcon aria-hidden="true" className="motion-safe:animate-spin" />
              Checking
            </Badge>
          ) : !check.ok ? (
            <Badge variant="destructive">
              <CircleAlertIcon aria-hidden="true" />
              Invalid
            </Badge>
          ) : (
            <Badge className="bg-success/10 text-success">
              <CheckIcon aria-hidden="true" />
              Valid
            </Badge>
          )}
        </div>
        <button
          type="button"
          aria-label="Project Validation"
          aria-expanded={expanded}
          aria-controls="validation-details"
          onClick={() => setExpanded(!expanded)}
          className="cursor-pointer text-muted-foreground after:absolute after:inset-0 @3xl:hidden"
        >
          <ChevronDownIcon
            aria-hidden="true"
            className={cn('size-4 motion-safe:transition-transform', expanded && 'rotate-180')}
          />
        </button>
      </div>
      <ScrollArea
        id="validation-details"
        className={cn('min-h-0 flex-1 @max-3xl:border-t', !expanded && '@max-3xl:hidden')}
      >
        <RecipeTools output={output} onError={onError} />
        {!check ? (
          <p className="p-4 text-muted-foreground">Checking recipe…</p>
        ) : check.ok ? (
          <Report report={check.report} />
        ) : (
          <div className="space-y-3 p-4 wrap-anywhere">
            <Alert variant="destructive">
              <CircleAlertIcon aria-hidden="true" />
              <AlertTitle>Recipe Is Invalid</AlertTitle>
              <AlertDescription>{check.message}</AlertDescription>
            </Alert>
            {check.issues.map((issue) => (
              <div key={issue.path + issue.message} className="space-y-1">
                <code className={cn(numeric, 'text-destructive')}>{issue.path || '(root)'}</code>
                <p>{issue.message}</p>
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
      <footer className="shrink-0 space-y-3 border-t px-4 py-2 @3xl:py-3">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">Assets</span>
            <Segmented<AssetMode>
              label="Assets"
              value={linked ? 'linked' : 'embedded'}
              options={[
                { value: 'embedded', label: 'Embedded' },
                { value: 'linked', label: 'Linked', disabled: !!output.reason },
              ]}
              onChange={onAssetModeChange}
            />
          </div>
          <SwitchField label="Include $schema" checked={!!output.schema} onChange={onSchemaChange} />
          <p className="text-xs text-muted-foreground" role="status">
            {output.bundleSchema && !output.count
              ? 'icon.json'
              : (output.reason ??
                (linked
                  ? `icon.json + ${output.count} ${output.count === 1 ? 'file' : 'files'} in assets/`
                  : `icon.json with ${output.count} embedded ${output.count === 1 ? 'image' : 'images'}`))}
            {output.bundleSchema && ' + icon.schema.json'}
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" aria-label={isCopied ? 'Copied' : 'Copy'} onClick={copy}>
            <span className="grid place-items-center" aria-live="polite">
              <span aria-hidden={isCopied} className="action-state">
                <ClipboardIcon aria-hidden="true" /> Copy
              </span>
              <span aria-hidden={!isCopied} className="action-state">
                <CheckIcon aria-hidden="true" /> Copied
              </span>
            </span>
          </Button>
          <Button className="flex-1" onClick={download} disabled={downloading} aria-busy={downloading}>
            <DownloadIcon aria-hidden="true" data-icon="inline-start" />
            {downloading ? 'Packaging…' : output.zip ? 'Download ZIP' : 'Download JSON'}
          </Button>
        </div>
      </footer>
    </aside>
  );
}

const row = 'flex min-h-7 items-center justify-between gap-2';
const count = 'pr-1 text-xs text-muted-foreground tabular-nums';
const enclosureLabels = { squircle: 'Squircle', square: 'Square', circle: 'Circle', transparent: 'Transparent' };

function Report({ report }: { readonly report: ValidationReport }) {
  const { targets, favicon, monochrome, warnings } = report;
  const enabled = targets.filter((target) => target.enabled);
  return (
    <>
      {warnings.length > 0 && (
        <Section title="Warnings" action={<span className={count}>{warnings.length}</span>}>
          {warnings.map((warning) => (
            <Alert key={warning} className="border-warning/20 bg-warning/5 text-warning">
              <TriangleAlertIcon aria-hidden="true" />
              <AlertDescription className="text-[13px] text-warning wrap-anywhere">{warning}</AlertDescription>
            </Alert>
          ))}
        </Section>
      )}
      <Section
        title="Targets"
        defaultOpen={false}
        action={
          <span className={count}>
            {enabled.length} of {targets.length}
          </span>
        }
      >
        <ul className="space-y-0.5">
          {targets.map(({ target, enabled, enclosure }) => (
            <li key={target} className={cn(row, !enabled && 'text-muted-foreground')}>
              <span>{TargetLabels[target]}</span>
              <span className="flex items-center gap-2 text-muted-foreground">
                {enabled && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'size-3 bg-muted-foreground/40',
                      enclosure === 'squircle' && 'rounded-[32%]',
                      enclosure === 'circle' && 'rounded-full',
                      enclosure === 'transparent' && 'border border-dashed bg-transparent',
                    )}
                  />
                )}
                {enabled ? enclosureLabels[enclosure] : 'Disabled'}
              </span>
            </li>
          ))}
        </ul>
      </Section>
      {report.exports.length > 0 && (
        <Section
          title="Custom Exports"
          defaultOpen={false}
          action={<span className={count}>{report.exports.length}</span>}
        >
          <ul className="space-y-2 font-mono text-xs wrap-anywhere">
            {report.exports.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </Section>
      )}
      <Section title="Derived Assets" defaultOpen={false}>
        <ul>
          <li className={row}>
            Favicon
            <span className="text-muted-foreground">
              {!favicon.vector ? 'PNG and ICO Only' : favicon.source === 'asset' ? 'Custom SVG' : 'From Artwork'}
            </span>
          </li>
          {monochrome.enabled && (
            <li className={row}>
              Android Themed
              <span className={monochrome.ready ? 'text-muted-foreground' : 'text-warning'}>
                {monochrome.ready ? 'Ready' : 'Unavailable'}
              </span>
            </li>
          )}
        </ul>
      </Section>
    </>
  );
}
