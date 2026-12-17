import {
  ColorPicker,
  ColorPickerArea,
  ColorPickerAreaThumb,
  ColorPickerChannelInput,
  ColorPickerSlider,
  ColorPickerSliderThumb,
} from '@ui-sdk/react/color-picker';
import type { ColorPickerOptions } from '@ui-sdk/react/color-picker';
import { PopoverContent, PopoverTitle } from '@ui-sdk/react/popover';
import { useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';

import { canonicalHex, displayColor, readColor, Transparent } from '#studio/color-input';
import type { ColorFormat } from '#studio/color-input';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { cn } from '#lib/utils';
import { CanvasEyedropper } from '#components/canvas-eyedropper';

const stackedPanels = '(width < 48rem)';

function subscribeLayout(notify: () => void) {
  const query = window.matchMedia(stackedPanels);
  query.addEventListener('change', notify);
  return () => query.removeEventListener('change', notify);
}

export function ColorPopoverContent({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  const stacked = useSyncExternalStore(
    subscribeLayout,
    () => window.matchMedia(stackedPanels).matches,
    () => false,
  );
  return (
    <PopoverContent
      side={stacked ? 'top' : 'right'}
      align={stacked ? 'end' : 'start'}
      sideOffset={8}
      className="z-60 max-h-(--available-height) w-[304px] max-w-[calc(100vw-1.5rem)] overflow-x-hidden overflow-y-auto rounded-xl bg-popover text-popover-foreground shadow-lg outline-none has-[dialog[open]]:opacity-0! has-[dialog[open]]:transition-none!"
    >
      <PopoverTitle className="sr-only">{title}</PopoverTitle>
      {children}
    </PopoverContent>
  );
}

const formats: Array<{ value: ColorFormat; label: string }> = [
  { value: 'hex', label: 'HEX' },
  { value: 'srgb', label: 'RGB' },
  { value: 'hsl', label: 'HSL' },
];
export const Checkerboard =
  'bg-checker-a bg-[conic-gradient(var(--color-checker-b)_25%,transparent_0_50%,var(--color-checker-b)_0_75%,transparent_0)] bg-size-[8px_8px]';

const thumb =
  'size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_1px_4px_#0007,0_0_0_1px_#0002] outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function ColorEditor(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onCommit: () => void;
  readonly opaqueOnly?: boolean;
  readonly children?: ReactNode;
  readonly palette?: ReactNode;
  readonly footer?: ReactNode;
}) {
  const [format, setFormat] = useState<ColorFormat>('hex');
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const [lastRgb, setLastRgb] = useState('#000000');
  const hex = readColor(props.value) ?? '#000000';
  const transparent = hex === Transparent;
  // Keep the hue under a transparent swatch while the picker is open. Raising
  // opacity from zero restores the same RGB, even though the recipe stores transparent black.
  const rgb = transparent ? lastRgb : hex.slice(0, 7);
  const value = displayColor(hex, format);

  function change(next: string) {
    setDraft(undefined);
    setError(undefined);
    if (next === hex) {
      return;
    }
    if (next === Transparent) {
      setLastRgb(rgb);
    }
    props.onChange(next);
  }

  function commit(text: string) {
    const next = readColor(text);
    if (!next || (props.opaqueOnly && next.length === 9)) {
      setError(!next ? 'Enter a HEX, RGB, or HSL color.' : 'This color must be opaque.');
      return;
    }
    change(next);
    props.onCommit();
  }

  const picker: ColorPickerOptions = {
    value: (transparent ? rgb + '00' : hex).toLowerCase(),
    format: 'hex',
    onValueChange: (color, details) => {
      const next = canonicalHex(color);
      // A new choice in the color plane should be visible even after clearing the fill.
      if (transparent && next === Transparent) {
        const nextRgb = color.slice(0, 7).toUpperCase();
        if (nextRgb !== rgb) {
          change(nextRgb);
        }
      } else if (details.reason === 'input-commit') {
        // UI-SDK reads the controlled value back in the same native change event.
        flushSync(() => change(next));
      } else {
        change(next);
      }
    },
    onValueCommit: props.onCommit,
  };
  return (
    <ColorPicker {...picker} className="grid min-w-0 grid-cols-1 gap-2.5 p-3">
      {props.children}
      <ColorPickerArea className="h-[clamp(112px,26dvh,166px)] cursor-crosshair rounded-lg bg-[image:var(--color-area-background)] ring-1 ring-inset ring-foreground/10">
        <ColorPickerAreaThumb
          className={cn(
            thumb,
            '[inset-inline-start:clamp(10px,calc(var(--area-x)*100%),100%_-_10px)]! top-[clamp(10px,calc((1_-_var(--area-y))*100%),100%_-_10px)]!',
          )}
          style={{ backgroundColor: rgb }}
        />
      </ColorPickerArea>
      <div
        className={cn(
          'grid min-w-0 items-center gap-x-2 gap-y-1',
          !props.opaqueOnly && 'grid-cols-[minmax(0,1fr)_3.25rem]',
        )}
      >
        <ColorPickerSlider
          channel="hue"
          className="mx-2 flex h-6 cursor-pointer items-center before:absolute before:-inset-x-2 before:h-3 before:rounded-full before:bg-[linear-gradient(to_right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)] before:ring-1 before:ring-inset before:ring-foreground/10"
        >
          <ColorPickerSliderThumb
            className={cn(thumb, 'top-1/2 bg-[hsl(from_var(--color-picker-color)_h_100%_50%/1)]')}
          />
        </ColorPickerSlider>
        {!props.opaqueOnly && (
          <>
            <Button
              type="button"
              aria-label="Transparent"
              title="Transparent"
              aria-pressed={transparent}
              variant="ghost"
              size="icon-sm"
              className="w-full aria-pressed:bg-primary/10"
              onClick={() => commit('transparent')}
            >
              <span
                className={cn(
                  'relative size-5 overflow-hidden rounded-sm border after:absolute after:inset-x-[-4px] after:top-1/2 after:h-0.5 after:-rotate-45 after:bg-red-500',
                  Checkerboard,
                )}
              />
            </Button>
            <ColorPickerSlider channel="alpha" className="mx-2 flex h-6 cursor-pointer items-center">
              <span
                aria-hidden="true"
                className={cn(
                  'pointer-events-none absolute -inset-x-2 h-3 rounded-full ring-1 ring-inset ring-foreground/10 after:absolute after:inset-0 after:rounded-full after:bg-[image:var(--color-slider-background)]',
                  Checkerboard,
                )}
              />
              <ColorPickerSliderThumb aria-label="Color Opacity" className={cn(thumb, 'top-1/2', Checkerboard)}>
                <span className="block size-full rounded-full" style={{ backgroundColor: hex }} />
              </ColorPickerSliderThumb>
            </ColorPickerSlider>
            <label className="flex h-7 cursor-text items-center gap-0.5 rounded-md bg-control px-1.5 text-xs ring ring-border focus-within:ring-primary">
              <ColorPickerChannelInput
                channel="alpha"
                aria-label="Color Opacity"
                onFocus={(event) => event.currentTarget.select()}
                className="min-w-0 flex-1 bg-transparent text-right tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <span className="text-muted-foreground">%</span>
            </label>
          </>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center rounded-lg bg-control shadow-xs ring ring-border focus-within:ring-primary">
          <Select
            items={formats}
            value={format}
            onValueChange={(next) => {
              if (next) {
                setFormat(next);
                setDraft(undefined);
                setError(undefined);
              }
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label="Color Format"
              className="shrink-0 border-r shadow-none ring-0 data-[size=sm]:h-8 data-[size=sm]:rounded-r-none"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false} className="z-70 w-60 p-1">
              {formats.map(({ value: mode, label }) => (
                <SelectItem key={mode} value={mode} className="text-xs">
                  <span className="w-8">{label}</span>
                  <span className="text-muted-foreground tabular-nums">{displayColor(hex, mode)}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label className="flex min-w-0 flex-1 items-center gap-2 px-2">
            {format === 'hex' && (
              <span
                aria-hidden="true"
                className={cn('size-4 shrink-0 overflow-hidden rounded-sm ring-1 ring-foreground/10', Checkerboard)}
              >
                <span className="block size-full" style={{ backgroundColor: hex }} />
              </span>
            )}
            <Input
              aria-label="Color Value"
              aria-invalid={!!error}
              autoComplete="off"
              spellCheck={false}
              value={draft ?? value}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setError(undefined);
              }}
              onPaste={(event) => {
                const text = event.clipboardData.getData('text');
                if (readColor(text)) {
                  event.preventDefault();
                  commit(text);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (draft !== undefined) {
                    commit(draft);
                  }
                  event.currentTarget.select();
                }
                if (event.key === 'Escape' && (draft !== undefined || error)) {
                  event.stopPropagation();
                  setDraft(undefined);
                  setError(undefined);
                }
              }}
              onBlur={() => {
                if (draft !== undefined) {
                  commit(draft);
                  setDraft(undefined);
                }
              }}
              className={cn(
                'h-8 rounded-none px-0 font-mono text-xs ring-0 focus-visible:ring-0',
                format !== 'hex' && 'font-sans tabular-nums',
                value.length > 22 && 'text-[11px]',
              )}
            />
          </label>
        </div>
        <CanvasEyedropper onPick={commit} />
      </div>
      {props.palette}
      {props.footer}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </ColorPicker>
  );
}
