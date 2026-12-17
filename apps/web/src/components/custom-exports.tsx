import { IconOutputSchema, MaxOutputs } from '@icon-studio/core/browser';
import { Schema } from 'effect';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Dispatch, ReactNode } from 'react';

import { IconButton, NumericField, Section } from '#components/controls';
import { VariantField } from '#components/export-style';
import { MainVariant } from '#engine/assignments';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import type { CustomExport, StudioAction, StudioState } from '#studio/state';

const validExports = Schema.is(IconOutputSchema.fields.exports);
const Formats = [
  { value: '.svg', label: '.svg' },
  { value: '.png', label: '.png' },
];

interface ExportProps {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly onError: (message: string) => void;
  readonly onEditVariant: (id: string) => void;
}

export function CustomExports({ locator, ...props }: ExportProps & { readonly locator: ReactNode }) {
  const files = props.state.config.output?.exports ?? [];
  const [open, setOpen] = useState(false);
  const added = useRef<number | null>(null);
  const list = useRef<HTMLDivElement>(null);

  function add() {
    added.current = files.length;
    props.dispatch({ type: 'add-export' });
    setOpen(true);
  }

  useEffect(() => {
    if (added.current === null || !open) {
      return;
    }
    const row = list.current?.children[added.current];
    if (!row) {
      return;
    }
    added.current = null;
    row.querySelector('input')?.select();
    const reveal = () => row.scrollIntoView({ block: 'nearest' });
    const panel = row.closest('[data-slot="collapsible-panel"]');
    if (!panel) {
      reveal();
      return;
    }
    // The sidebar cannot scroll to a new row until the opening panel has made room for it.
    const observer = new ResizeObserver(() => {
      reveal();
      if (panel.clientHeight >= panel.scrollHeight) {
        observer.disconnect();
      }
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [open, files.length]);

  return (
    <Section
      title="Custom Exports"
      open={open}
      onOpenChange={setOpen}
      action={
        <>
          {locator}
          <IconButton label="Add Custom Export" disabled={files.length >= MaxOutputs} onClick={add}>
            <PlusIcon aria-hidden="true" />
          </IconButton>
        </>
      }
    >
      <p className="text-xs text-muted-foreground">
        Export individual SVG or PNG files. Paths start at the output root.
      </p>
      {files.length === 0 ? (
        <Button variant="outline" onClick={add}>
          <PlusIcon aria-hidden="true" /> Add Export
        </Button>
      ) : (
        <div ref={list} className="divide-y">
          {files.map((item, index) => (
            <ExportRow key={index} item={item} index={index} {...props} />
          ))}
        </div>
      )}
    </Section>
  );
}

function ExportRow({
  item,
  index,
  state,
  dispatch,
  onError,
  onEditVariant,
}: ExportProps & {
  readonly item: CustomExport;
  readonly index: number;
}) {
  const [draft, setDraft] = useState<string>();
  const canceled = useRef(false);
  const extension = item.file.slice(-4);
  const path = item.file.slice(0, -4);

  function update(patch: Partial<CustomExport>) {
    dispatch({ type: 'update-export', index, patch });
  }

  function rename(file: string) {
    if (file === item.file) {
      return;
    }
    if (!validExports([{ file }]) || file.slice(0, -4).endsWith('/')) {
      onError('Enter a relative file path such as logo or branding/logo.');
      return;
    }
    if (
      state.config.output?.exports?.some((other, i) => i !== index && other.file.toLowerCase() === file.toLowerCase())
    ) {
      onError(`Another export already uses ${file}. Choose a different path.`);
      return;
    }
    update({ file });
    dispatch({ type: 'commit-history' });
  }

  return (
    <fieldset className="grid min-w-0 scroll-my-3 gap-2 py-4 first:pt-0 last:pb-0">
      <legend className="sr-only">{item.file}</legend>
      <div className="flex min-w-0 items-center gap-1">
        <div className="flex min-w-0 flex-1 items-center rounded-lg bg-control ring ring-border focus-within:ring-primary/60">
          <Input
            aria-label="File Path"
            title={item.file}
            placeholder="branding/logo"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="none"
            className="flex-1 bg-transparent ring-0 focus-visible:ring-0"
            value={draft ?? path}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' || event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                canceled.current = event.key === 'Escape';
                event.currentTarget.blur();
              }
            }}
            onBlur={() => {
              const name = draft?.trim();
              if (name !== undefined && !canceled.current && name !== path) {
                const suffix = /\.(svg|png)$/iu.exec(name);
                rename(suffix ? name.slice(0, -4) + suffix[0].toLowerCase() : name + extension);
              }
              canceled.current = false;
              setDraft(undefined);
            }}
          />
          <Select
            items={Formats}
            value={extension}
            onValueChange={(format) => {
              if (format) {
                rename(path + format);
              }
            }}
          >
            <SelectTrigger
              aria-label="File Format"
              className="shrink-0 rounded-l-none border-l px-2 shadow-none ring-0 focus-visible:ring-0"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Formats.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <IconButton label={'Remove ' + item.file} onClick={() => dispatch({ type: 'remove-export', index })}>
          <Trash2Icon aria-hidden="true" />
        </IconButton>
      </div>
      <VariantField
        config={state.config}
        assignment={MainVariant}
        value={item.variant}
        onChange={(variant) => update({ variant })}
        onEditVariant={onEditVariant}
      />
      <NumericField
        label={extension === '.svg' ? 'SVG Size' : 'PNG Size'}
        min={16}
        max={4096}
        value={item.size ?? 1024}
        unit="px"
        onChange={(size) => update({ size: Math.round(size) })}
      />
    </fieldset>
  );
}
