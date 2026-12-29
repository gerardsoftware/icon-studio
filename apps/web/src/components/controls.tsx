// Compact inspector controls built on shadcn parts: a labeled slider with a numeric readout, a switch row, a
// select, a segmented toggle group, a collapsible section and a tooltip icon button.

import { formatColor, parseColor } from '@ui-sdk/core/color';
import {
  NumberInput,
  NumberInputControl,
  NumberInputScrubArea,
  NumberInputScrubAreaCursor,
} from '@ui-sdk/react/number-input';
import { Popover, PopoverTrigger } from '@ui-sdk/react/popover';
import { ChevronRightIcon, MoveHorizontalIcon } from 'lucide-react';
import { createContext, useContext, useId } from 'react';
import type { ReactNode } from 'react';

import { Button } from '#components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '#components/ui/collapsible';
import { Checkerboard, ColorEditor, ColorPopoverContent } from '#components/color-editor';
import { Label } from '#components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { Slider } from '#components/ui/slider';
import { Switch } from '#components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '#components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/ui/tooltip';
import { cn } from '#lib/utils';

/** Shared text styles for field labels and numeric readouts. */
export const fieldLabel = 'truncate text-[13px] font-medium text-foreground';
export const numeric = 'font-mono text-xs tabular-nums';
const labeledRow = 'grid grid-cols-[6.25rem_minmax(0,1fr)] items-center gap-2.5';
/** A label sized to its text, for a select in a toolbar. */
const compactRow = 'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2';

export interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
}

/** Ends the current undo step when a slider is released, so each drag undoes on its own. */
export const SliderCommitContext = createContext<() => void>(() => {});
interface NumericProps {
  readonly ariaLabel?: string;
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step?: number;
  readonly unit?: string;
  readonly disabled?: boolean;
  readonly onChange: (value: number) => void;
  readonly onCommit?: (value: number) => void;
}

/** The label is a horizontal scrub handle. The input supports typing, arrows and Shift for ten steps. */
export function NumericField(
  props: NumericProps & { readonly compact?: boolean; readonly slider?: boolean; readonly icon?: ReactNode },
) {
  const commit = useContext(SliderCommitContext);
  const step = props.step ?? 1;
  function finish(value: number | null) {
    if (value !== null) {
      props.onCommit?.(value);
    }
    commit();
  }
  return (
    <NumberInput
      className={cn(
        'flex min-w-0 items-center gap-2 data-disabled:opacity-50',
        props.compact && 'h-8 gap-1 rounded-md bg-control px-2 ring ring-border focus-within:ring-primary/60',
      )}
      value={props.value}
      min={props.min}
      max={props.max}
      step={step}
      largeStep={step * 10}
      disabled={props.disabled === true}
      format={{ maximumFractionDigits: step < 0.01 ? 6 : 2, useGrouping: false }}
      onValueChange={(value) => {
        if (value !== null) {
          props.onChange(value);
        }
      }}
      onValueCommit={finish}
    >
      {props.label && (
        <NumberInputScrubArea
          className={cn(
            'cursor-ew-resize touch-none select-none',
            props.compact ? 'py-2 pr-1 text-xs text-muted-foreground' : [fieldLabel, 'w-25 shrink-0 py-1'],
          )}
          title="Drag to adjust. Hold Shift for larger steps."
        >
          {props.icon ?? props.label}
        </NumberInputScrubArea>
      )}
      <NumberInputScrubAreaCursor>
        <MoveHorizontalIcon className="size-4" aria-hidden="true" />
      </NumberInputScrubAreaCursor>
      {props.slider && (
        <Slider
          compact
          className="flex-1"
          label={props.ariaLabel ?? props.label}
          min={props.min}
          max={props.max}
          step={step}
          value={props.value}
          disabled={props.disabled === true}
          onValueChange={props.onChange}
          onValueCommit={finish}
        />
      )}
      <div
        className={cn(
          'flex min-w-0 items-center gap-0.5 text-[13px] tabular-nums',
          props.slider ? 'w-15 shrink-0' : 'flex-1',
          !props.compact && 'h-7 rounded-md bg-control px-1.5 ring ring-border focus-within:ring-primary/60',
        )}
      >
        <NumberInputControl
          aria-label={props.ariaLabel ?? props.label}
          className="w-full min-w-0 bg-transparent text-right outline-none"
          onFocus={(event) => event.currentTarget.select()}
        />
        {props.unit && <span className="text-xs text-muted-foreground">{props.unit}</span>}
      </div>
    </NumberInput>
  );
}

export function SliderField(props: NumericProps) {
  const commitHistory = useContext(SliderCommitContext);
  const step = props.step ?? 1;
  const digits = step < 1 ? Math.max(0, Math.ceil(-Math.log10(step))) : 0;

  return (
    <div className="grid grid-cols-[6.25rem_minmax(0,1fr)] items-start gap-2.5">
      <span className={cn(fieldLabel, 'leading-6')}>{props.label}</span>
      <Slider
        value={props.value}
        min={props.min}
        max={props.max}
        step={step}
        disabled={props.disabled === true}
        label={props.label}
        format={(value) => value.toFixed(digits) + (props.unit ?? '')}
        onValueChange={(value) => props.onChange(value)}
        onValueCommit={(value) => {
          props.onCommit?.(value);
          commitHistory();
        }}
      />
    </div>
  );
}

export function SwitchField(props: {
  readonly label: string;
  readonly checked: boolean;
  readonly heading?: boolean;
  readonly disabled?: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <Label className="flex items-center justify-between gap-2 py-1">
      <span className={props.heading ? 'text-sm font-semibold' : fieldLabel}>{props.label}</span>
      <Switch
        checked={props.checked}
        disabled={props.disabled === true}
        onCheckedChange={(checked) => props.onChange(checked)}
      />
    </Label>
  );
}

export function SelectField<T extends string>(props: {
  readonly label: string;
  readonly value: T;
  readonly options: ReadonlyArray<Option<T>>;
  readonly onChange: (value: T) => void;
  /** Sizes the label to its text instead of the inspector's label column. */
  readonly isCompact?: boolean;
  readonly hideLabel?: boolean;
}) {
  const labelId = useId();
  return (
    <div className={props.hideLabel ? 'min-w-0' : props.isCompact === true ? compactRow : labeledRow}>
      <span id={labelId} className={props.hideLabel ? 'sr-only' : fieldLabel}>
        {props.label}
      </span>
      <Select
        items={props.options.map((option) => ({ value: option.value, label: option.label }))}
        value={props.value}
        onValueChange={(value) => {
          const option = props.options.find((candidate) => candidate.value === value);
          if (option) {
            props.onChange(option.value);
          }
        }}
      >
        <SelectTrigger
          aria-labelledby={labelId}
          className={cn('w-full min-w-0', props.hideLabel && 'h-8 rounded-md px-2 text-[13px]')}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {props.options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** A stock shadcn Tabs bar used as a single-choice segmented picker. */
export function Segmented<T extends string>(props: {
  readonly label: string;
  readonly value: T;
  readonly options: ReadonlyArray<Option<T> & { readonly disabled?: boolean }>;
  readonly onChange: (value: T) => void;
  readonly children?: ReactNode;
  readonly isFullWidth?: boolean;
  readonly className?: string;
}) {
  return (
    <Tabs
      value={props.value}
      onValueChange={(value) => {
        const option = props.options.find((candidate) => candidate.value === value);
        if (option && !option.disabled) {
          props.onChange(option.value);
        }
      }}
      className={cn('gap-0', props.isFullWidth === true && 'w-full', props.className)}
    >
      <TabsList
        data-segmented=""
        aria-label={props.label}
        className={props.isFullWidth === true ? 'w-full' : 'h-6.5 rounded-md'}
      >
        {props.options.map((option) => (
          <TabsTrigger
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className={props.isFullWidth === true ? 'px-2 text-[13px]' : 'flex-none rounded px-2 text-xs'}
          >
            {option.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {props.children}
    </Tabs>
  );
}

export function Section(props: {
  readonly title: ReactNode;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible
      open={props.open}
      onOpenChange={props.onOpenChange}
      defaultOpen={props.defaultOpen ?? true}
      className="border-b"
    >
      <div className="group/section flex items-center justify-between pr-3">
        <CollapsibleTrigger className="group flex flex-1 cursor-pointer items-center gap-1.5 px-4 py-3 text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset">
          <ChevronRightIcon aria-hidden="true" className="section-chevron size-3.5 group-aria-expanded:rotate-90" />
          {props.title}
        </CollapsibleTrigger>
        {props.action}
      </div>
      <CollapsibleContent>
        <div className="flex flex-col gap-3 px-4 pb-4">{props.children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function ColorField(props: {
  readonly compact?: boolean;
  readonly labelNode?: ReactNode;
  readonly palette?: ReactNode;
  readonly action?: ReactNode;
  readonly displayName?: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onCommit?: () => void;
}) {
  const commit = useContext(SliderCommitContext);
  const parsed = parseColor(props.value);
  const hex = parsed ? formatColor(parsed, 'hex').toUpperCase() : props.value;

  return (
    <div
      className={cn(
        props.compact ? 'grid min-w-0' : labeledRow,
        props.action && 'grid-cols-[6.25rem_minmax(0,1fr)_auto] gap-1.5',
      )}
    >
      {!props.compact && (props.labelNode ?? <span className={fieldLabel}>{props.label}</span>)}
      <Popover>
        <PopoverTrigger
          aria-label={props.label === 'Color' ? 'Choose Color' : `Choose ${props.label} Color`}
          render={
            <Button
              variant="outline"
              className={cn('min-w-0 justify-start gap-2', props.compact && 'h-8 rounded-md bg-control px-2')}
            />
          }
        >
          <span className={cn('size-4 shrink-0 overflow-hidden rounded-sm border', Checkerboard)}>
            <span className="block size-full" style={{ background: hex }} />
          </span>
          <span className={cn('truncate', props.displayName ? 'text-xs' : numeric)}>{props.displayName ?? hex}</span>
        </PopoverTrigger>
        <ColorPopoverContent title={`${props.label} Color`}>
          <ColorEditor
            value={props.value}
            onChange={props.onChange}
            onCommit={props.onCommit ?? commit}
            palette={props.palette}
          />
        </ColorPopoverContent>
      </Popover>
      {props.action}
    </div>
  );
}

/** A compact icon-only button with a tooltip naming its action. */
export function IconButton(props: {
  readonly label: string;
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly active?: boolean;
  readonly size?: 'icon-xs' | 'icon-sm';
  readonly className?: string;
  readonly onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant={props.active === true ? 'secondary' : 'ghost'}
            size={props.size ?? 'icon-sm'}
            aria-label={props.label}
            aria-pressed={props.active}
            disabled={props.disabled === true}
            onClick={(event) => {
              event.stopPropagation();
              props.onClick();
            }}
            className={cn(props.active !== true && 'text-muted-foreground hover:text-foreground', props.className)}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipContent>{props.label}</TooltipContent>
    </Tooltip>
  );
}
