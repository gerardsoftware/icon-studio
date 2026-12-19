import { useMemo } from 'react';

import { IconThumbnail } from '#components/icon-thumbnail';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import type { StudioEngine } from '#engine/studio-engine';
import { Presets } from '#presets/presets';
import type { Preset } from '#presets/presets';

export function NewIconDialog(props: {
  readonly engine: StudioEngine;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onChoose: (preset: Preset) => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New Icon</DialogTitle>
          <DialogDescription>Start with a blank icon or choose a preset.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {Presets.map((preset) => (
            <Button
              key={preset.id}
              variant="outline"
              className="h-auto min-w-0 flex-col gap-2 px-1 py-3 text-[13px] hover:ring-primary/60"
              onClick={() => props.onChoose(preset)}
            >
              <PresetPreview engine={props.engine} preset={preset} />
              {preset.label}
            </Button>
          ))}
        </div>
        <DialogClose render={<Button className="justify-self-end" variant="outline" />}>Cancel</DialogClose>
      </DialogContent>
    </Dialog>
  );
}

export function PresetPreview({ engine, preset }: { readonly engine: StudioEngine; readonly preset: Preset }) {
  const files = useMemo(() => new Map(Object.entries(preset.files)), [preset]);
  // Only the exact built-in definitions have corresponding build assets.
  // An edited project can share a preset ID while its artwork differs.
  if (import.meta.env.PROD && Presets.includes(preset)) {
    return (
      <img
        src={`${import.meta.env.BASE_URL}presets/${preset.id}.png`}
        alt=""
        width={128}
        height={128}
        className="size-16 shrink-0 rounded-2xl"
      />
    );
  }
  return <IconThumbnail engine={engine} config={preset.config} files={files} />;
}
