import type { ComponentProps } from 'react';
import {
  SliderControl,
  SliderIndicator,
  Slider as SliderRoot,
  SliderThumb,
  SliderTrack,
  SliderValue,
} from '@ui-sdk/react/slider';
import type { SliderOptions } from '@ui-sdk/react/slider';
import { cn } from 'cn';

type SliderProps = SliderOptions<number> &
  Omit<ComponentProps<typeof SliderRoot>, keyof SliderOptions<number>> & {
    label: string;
    compact?: boolean;
    value: number;
  };

/** Compact single-value slider for the inspector and platform settings. */
function Slider({ className, compact, label, value, min = 0, max = 100, ...props }: SliderProps) {
  const fraction = (value - min) / (max - min);
  return (
    <SliderRoot<number>
      className={cn('min-w-0 text-xs tabular-nums data-disabled:opacity-50', className)}
      value={value}
      min={min}
      max={max}
      thumbAlignment="edge"
      {...props}
    >
      <div className={cn('h-6 rounded-md bg-muted p-[3px] ring ring-border', compact && 'h-5')}>
        <SliderControl className="relative flex h-full cursor-pointer touch-none items-center select-none data-disabled:cursor-not-allowed">
          {/* Edge-aligned thumbs travel between centers half a thumb from either end. */}
          <SliderTrack className="relative mx-2 h-full grow">
            <SliderIndicator className="-mx-2 h-full box-content rounded bg-overlay px-2 shadow-sm" />
          </SliderTrack>
          <SliderThumb
            aria-label={label}
            className="flex h-full w-4 cursor-grab items-center justify-center rounded outline-none has-focus-visible:ring-2 has-focus-visible:ring-primary active:cursor-grabbing"
          >
            <span aria-hidden="true" className="h-1/2 w-0.5 rounded-full bg-contrast/25" />
          </SliderThumb>
        </SliderControl>
      </div>
      {/* Leave room for the moving value when the thumb approaches a limit. */}
      {!compact && (
        <div aria-hidden="true" className="relative mt-2 flex justify-between text-muted-foreground">
          {/* Follow the grip (3px inset + 8px half-thumb), keeping the badge clear of scrollbars. */}
          <SliderValue
            className="pointer-events-none absolute -translate-x-1/2 rounded bg-contrast px-1.5 font-medium whitespace-nowrap text-background"
            style={{ left: `clamp(1.375rem, 11px + (100% - 22px) * ${fraction}, 100% - 1.375rem)` }}
          />
          <span className={fraction < 0.3 ? 'invisible' : undefined}>{min}</span>
          <span className={fraction > 0.7 ? 'invisible' : undefined}>{max}</span>
        </div>
      )}
    </SliderRoot>
  );
}

export { Slider };
