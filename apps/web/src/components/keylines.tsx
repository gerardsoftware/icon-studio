import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover';
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, RulerIcon } from 'lucide-react';
import { useMemo, useState } from 'react';

import { NumericField } from '#components/controls';
import { Button } from '#components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/ui/tooltip';
import { getKeylines, PresetNames } from '#studio/keylines';
import type { KeylinePreset, Keylines } from '#studio/keylines';

const Descriptions = {
  Basic: 'Frame, centers and diagonals',
  Apple: 'Construction grid for iOS and macOS',
  Android: '66 dp safe circle on a 108 dp layer',
  PWA: 'Maskable safe circle, 80% diameter',
  Favicon: '16 × 16 grid and actual-size preview',
  Custom: 'Margins and draggable guides',
};

export interface KeylineSettings {
  readonly preset: KeylinePreset;
  readonly horizontal: number;
  readonly vertical: number;
}

export function KeylinePicker(props: {
  settings: KeylineSettings;
  visible: boolean;
  onChange: (settings: KeylineSettings) => void;
  rulers: boolean;
  onToggleRulers: () => void;
}) {
  const [panel, setPanel] = useState<'presets' | 'custom' | null>(null);
  const { settings } = props;
  return (
    <Popover open={panel !== null} onOpenChange={(open) => setPanel(open ? 'presets' : null)}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="w-4 text-muted-foreground"
                  aria-label="Keyline Presets"
                />
              }
            />
          }
        >
          <ChevronDownIcon className="size-3.5" aria-hidden="true" />
        </TooltipTrigger>
        {!panel && <TooltipContent>Keyline Presets</TooltipContent>}
      </Tooltip>
      <PopoverContent
        side="top"
        sideOffset={10}
        onPointerMove={(event) => event.stopPropagation()}
        className="z-50 w-72 max-w-[calc(100vw-2rem)] max-h-(--available-height) overflow-y-auto rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg outline-none"
      >
        {panel !== 'custom' ? (
          <>
            <PopoverTitle className="px-2 py-1.5 text-sm font-semibold">Keyline Presets</PopoverTitle>
            {PresetNames.map((preset) => (
              <Button
                key={preset}
                variant="ghost"
                aria-label={preset}
                aria-pressed={props.visible && preset === settings.preset}
                className="h-auto w-full justify-start gap-3 px-2 py-1.5 @max-[375px]/stage:py-1 text-left aria-pressed:bg-primary/10 aria-pressed:text-link"
                onClick={() => {
                  props.onChange({ ...settings, preset });
                  setPanel(preset === 'Custom' ? 'custom' : null);
                }}
              >
                <span
                  aria-hidden="true"
                  className="size-7 shrink-0 bg-current"
                  style={{ maskImage: Thumbnails.get(preset) }}
                />
                <span className="flex flex-col text-[13px]">
                  {preset}
                  <span className="text-xs font-normal whitespace-normal text-muted-foreground">
                    {Descriptions[preset]}
                  </span>
                </span>
                {preset === 'Custom' && (
                  <ChevronRightIcon aria-hidden="true" className="ml-auto text-muted-foreground" />
                )}
              </Button>
            ))}
          </>
        ) : (
          <>
            <div className="flex items-center gap-1 px-0.5 py-1">
              <Button variant="ghost" size="icon-sm" aria-label="Back to Presets" onClick={() => setPanel('presets')}>
                <ChevronLeftIcon aria-hidden="true" />
              </Button>
              <PopoverTitle className="text-sm font-semibold">Custom Keylines</PopoverTitle>
            </div>
            <div className="flex flex-col gap-2 border-t px-2 py-2.5">
              <NumericField
                label="Left / Right"
                value={settings.horizontal}
                unit="%"
                min={0}
                max={49.99}
                step={0.5}
                onChange={(horizontal) => props.onChange({ ...settings, horizontal })}
              />
              <NumericField
                label="Top / Bottom"
                value={settings.vertical}
                unit="%"
                min={0}
                max={49.99}
                step={0.5}
                onChange={(vertical) => props.onChange({ ...settings, vertical })}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  props.onToggleRulers();
                  setPanel(null);
                }}
              >
                <RulerIcon aria-hidden="true" />
                {props.rulers ? 'Hide Rulers' : 'Show Rulers'}
              </Button>
              <p className="text-xs text-muted-foreground">Drag from a ruler to add a guide.</p>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

// Only the strokes sample the local contrast. Keep the mask independent of preview renders and zoom.
function keylineImage(lines: Keylines) {
  const position = (value: number) => 50 + ((value - 0.5) * 100) / lines.frame;
  const mask = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" stroke="black" fill="none">
    <style>*{vector-effect:non-scaling-stroke}</style>
    <rect width="100" height="100" stroke-width="2"/>
    <path opacity="0.66" d="${lines.x.map((x) => `M${position(x)} 0V100`).join('')}${lines.y.map((y) => `M0 ${position(y)}H100`).join('')}${lines.diagonals ? 'M0 0L100 100M100 0L0 100' : ''}"/>
    ${lines.radii.map((r) => `<circle cx="50" cy="50" r="${(r * 100) / lines.frame}"/>`).join('')}
  </svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(mask)}")`;
}

const Thumbnails = new Map(PresetNames.map((preset) => [preset, keylineImage(getKeylines(preset, 14, 14))]));

export function KeylineOverlay({ scale, visible, lines }: { scale: number; visible: boolean; lines: Keylines }) {
  const maskImage = useMemo(() => keylineImage(lines), [lines]);
  return (
    <div
      aria-hidden="true"
      data-visible={visible}
      className="canvas-keylines pointer-events-none absolute top-1/2 left-1/2 aspect-square -translate-1/2"
      style={{ width: `${scale * lines.frame * 100}%`, maskImage }}
    />
  );
}
