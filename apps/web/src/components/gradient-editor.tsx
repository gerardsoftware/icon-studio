import { colorAlpha } from '@icon-studio/core/browser';
import { Checkerboard } from '#components/color-editor';
import { ArrowLeftRightIcon, ArrowUpIcon, MinusIcon, PlusIcon, RotateCwIcon } from 'lucide-react';
import { useId, useRef } from 'react';
import type { PointerEvent } from 'react';

import { IconButton, NumericField } from '#components/controls';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { Property } from '#components/variables';
import { cn } from '#lib/utils';
import { editGradient, gradientPaint, MaxStops, MinStops } from '#studio/gradient';
import type { Gradient, GradientChange, GradientEdit } from '#studio/gradient';

interface GradientProps {
  readonly fill: Gradient;
  readonly selected: number;
  readonly layer?: boolean;
  readonly onSelect: (index: number) => void;
  readonly onChange: (change: GradientChange) => void;
  readonly onCommit: () => void;
}

function position(event: PointerEvent<HTMLDivElement>) {
  const { left, width } = event.currentTarget.getBoundingClientRect();
  return Math.min(1, Math.max(0, (event.clientX - left) / width));
}

export function GradientEditor({ fill, selected, layer, onChange, onSelect, onCommit }: GradientProps) {
  const { stops, angle = 180 } = fill;
  const stop = stops[selected];
  const dialMoved = useRef(false);
  // Capture on the track, which stays mounted when a stop crosses a neighbor.
  const drag = useRef<{ pointerId: number; fill: Gradient; selected: number; shift: number } | null>(null);
  if (!stop) {
    return null;
  }
  const full = stops.length >= MaxStops;
  const canRemove = stops.length > MinStops;
  function change(edit: GradientEdit, index = selected, current = fill) {
    const next = editGradient(current, index, edit);
    onSelect(next.selected);
    onChange(next);
    return next;
  }
  function apply(edit: GradientEdit, index = selected) {
    change(edit, index);
    onCommit();
  }
  function begin(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) {
      return;
    }
    const path = event.nativeEvent.composedPath();
    const handle = Array.from(event.currentTarget.querySelectorAll('button')).find((button) => path.includes(button));
    if (!handle && full) {
      return;
    }
    const offset = position(event);
    const next = handle ? { fill, selected: Number(handle.dataset.stop) } : change({ type: 'add', offset });
    if (handle) {
      onSelect(next.selected);
      handle.focus({ preventScroll: true });
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      ...next,
      pointerId: event.pointerId,
      shift: handle ? (stops[next.selected]?.offset ?? offset) - offset : 0,
    };
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return;
    }
    const offset = Math.max(0, Math.min(1, Math.round((position(event) + gesture.shift) * 1000) / 1000));
    if (gesture.fill.stops[gesture.selected]?.offset === offset) {
      return;
    }
    drag.current = { ...gesture, ...change({ type: 'move', offset }, gesture.selected, gesture.fill) };
  }
  const options = stops.map((item, index) => ({ value: String(index), label: 'Stop ' + (index + 1), ...item }));
  const selector = (
    <Select
      items={options}
      value={String(selected)}
      onValueChange={(value) => {
        if (value !== null) {
          onSelect(Number(value));
        }
      }}
    >
      <SelectTrigger size="sm" className="w-full data-[size=sm]:h-8" aria-label="Selected Stop">
        <span
          className={cn(
            'size-4 shrink-0 overflow-hidden rounded-sm ring-1 ring-inset ring-foreground/10',
            Checkerboard,
          )}
        >
          <span className="block size-full" style={{ backgroundColor: stop.color }} />
        </span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="z-70 min-w-48" align="start" alignItemWithTrigger={false}>
        {options.map((item) => (
          <SelectItem key={item.value} value={item.value} className="text-xs">
            <span
              className={cn(
                'size-4 shrink-0 overflow-hidden rounded-sm ring-1 ring-inset ring-foreground/10',
                Checkerboard,
              )}
            >
              <span className="block size-full" style={{ backgroundColor: item.color }} />
            </span>
            {item.label}
            <span className="ml-auto text-muted-foreground tabular-nums">
              {Math.round(item.offset * 10_000) / 100}%
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  return (
    <div role="group" aria-label="Gradient" className="grid min-w-0 gap-2">
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <NumericField
            compact
            label="Angle"
            ariaLabel="Gradient Angle"
            value={angle}
            min={-360}
            max={360}
            unit="°"
            onChange={(value) => change({ type: 'angle', angle: value })}
            onCommit={onCommit}
          />
        </div>
        <button
          type="button"
          aria-label="Gradient Direction"
          title="Drag to set direction. Hold Shift to snap to 15°. Click to rotate 45°."
          className="group grid size-7 touch-none cursor-grab place-items-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-primary active:cursor-grabbing"
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return;
            }
            event.currentTarget.setPointerCapture(event.pointerId);
            dialMoved.current = false;
          }}
          onPointerMove={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
              return;
            }
            const bounds = event.currentTarget.getBoundingClientRect();
            const x = event.clientX - bounds.left - bounds.width / 2;
            const y = event.clientY - bounds.top - bounds.height / 2;
            if (Math.hypot(x, y) < 5) {
              return;
            }
            dialMoved.current = true;
            const step = event.shiftKey ? 15 : 1;
            const degrees = (Math.atan2(x, -y) * 180) / Math.PI;
            const next = (Math.round(degrees / step) * step + 360) % 360;
            if (next !== angle) {
              change({ type: 'angle', angle: next });
            }
          }}
          onLostPointerCapture={onCommit}
          onClick={(event) => {
            if (event.detail === 0 || !dialMoved.current) {
              apply({ type: 'angle', angle: (angle + 405) % 360 });
            }
          }}
        >
          <span className="grid size-5.5 place-items-center rounded-full border group-hover:bg-accent">
            <ArrowUpIcon aria-hidden="true" className="size-3.5" style={{ transform: `rotate(${angle}deg)` }} />
          </span>
        </button>
        <IconButton label="Rotate Gradient 90°" onClick={() => apply({ type: 'angle', angle: (angle + 450) % 360 })}>
          <RotateCwIcon />
        </IconButton>
        <IconButton label="Reverse Gradient" onClick={() => apply({ type: 'reverse' })}>
          <ArrowLeftRightIcon />
        </IconButton>
        <span className="mx-1 h-4 border-l" />
        <IconButton label="Add Stop" disabled={full} onClick={() => apply({ type: 'add' })}>
          <PlusIcon />
        </IconButton>
        <IconButton label="Remove Stop" disabled={!canRemove} onClick={() => apply({ type: 'remove' })}>
          <MinusIcon />
        </IconButton>
      </div>
      <div
        role="group"
        aria-label="Gradient Stops"
        className={cn('relative mx-3.5 h-15 touch-none select-none', !full && 'cursor-copy')}
        title={full ? 'Up to eight stops' : 'Click to add a stop. Drag a stop to move it.'}
        onPointerDown={begin}
        onPointerMove={move}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointerId === event.pointerId) {
            drag.current = null;
            onCommit();
          }
        }}
      >
        <div
          className={cn(
            'pointer-events-none absolute top-1 -inset-x-3.5 flex h-7 overflow-hidden rounded-md',
            Checkerboard,
          )}
        >
          <span className="w-3.5" style={{ backgroundColor: stops[0]?.color }} />
          <span className="flex-1" style={{ backgroundImage: gradientPaint(fill, 'to right') }} />
          <span className="w-3.5" style={{ backgroundColor: stops.at(-1)?.color }} />
          <span className="absolute inset-0 rounded-md ring-1 ring-inset ring-foreground/15" />
        </div>
        {stops.map(({ offset, color }, index) => (
          <button
            key={index}
            type="button"
            data-stop={index}
            aria-label={`Stop ${index + 1}, ${Math.round(offset * 10_000) / 100}%, ${color}`}
            aria-pressed={index === selected}
            title={`Stop ${index + 1} · ${Math.round(offset * 10_000) / 100}% · ${color}`}
            className="absolute top-5 grid h-10 w-8 -translate-x-1/2 cursor-grab place-items-center rounded-sm outline-none focus-visible:z-20 focus-visible:ring-2 focus-visible:ring-primary active:cursor-grabbing aria-pressed:z-10"
            style={{ left: offset * 100 + '%' }}
            onClick={(event) => {
              if (event.detail === 0) {
                onSelect(index);
              }
            }}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 0.1 : 0.01;
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                const next = change(
                  { type: 'move', offset: offset + (event.key === 'ArrowLeft' ? -step : step) },
                  index,
                );
                onCommit();
                event.currentTarget.parentElement
                  ?.querySelector<HTMLButtonElement>(`[data-stop="${next.selected}"]`)
                  ?.focus({ preventScroll: true });
              } else if (event.key === 'Backspace' || event.key === 'Delete') {
                if (canRemove) {
                  apply({ type: 'remove' }, index);
                }
              } else {
                return;
              }
              event.stopPropagation();
              event.preventDefault();
            }}
          >
            <StopHandle color={color} selected={index === selected} />
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 items-center gap-2">
        {layer ? (
          <Property name={`stop.${selected}`} label={`Gradient Stop ${selected + 1}`}>
            {selector}
          </Property>
        ) : (
          selector
        )}
        <NumericField
          compact
          label="Position"
          ariaLabel="Stop Position"
          value={Math.round(stop.offset * 10_000) / 100}
          min={0}
          max={100}
          unit="%"
          onChange={(value) => change({ type: 'move', offset: value / 100 })}
          onCommit={onCommit}
        />
      </div>
    </div>
  );
}

/** A light and a dark edge keep the marker legible against both the ramp and the panel. */
function StopHandle({ color, selected }: { readonly color: string; readonly selected: boolean }) {
  const pattern = useId();
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 28 34"
      data-slot="gradient-stop"
      className={cn(
        'w-7 overflow-visible drop-shadow-sm motion-safe:transition-transform motion-safe:duration-120',
        !selected && 'scale-85 hover:scale-95',
      )}
    >
      <path
        d="M14 1 21 8H22Q26 8 26 12V27Q26 32 21 32H7Q2 32 2 27V12Q2 8 6 8H7Z"
        fill="white"
        strokeLinejoin="round"
        className={selected ? 'stroke-contrast dark:fill-neutral-900' : 'stroke-black/50'}
        strokeWidth={selected ? 2.5 : 1}
      />
      {colorAlpha(color) < 1 && (
        <>
          <pattern id={pattern} width="8" height="8" patternUnits="userSpaceOnUse">
            <rect width="8" height="8" fill="#fff" />
            <path d="M0 0h4v4H0zM4 4h4v4H4z" fill="#ccc" />
          </pattern>
          <rect x="5" y="11" width="18" height="18" rx="3" fill={`url(#${pattern})`} />
        </>
      )}
      <rect x="5" y="11" width="18" height="18" rx="3" fill={color} stroke="rgb(0 0 0 / 15%)" />
      {selected && (
        <path
          d="m9.5 20 3 3 6-6"
          stroke={checkColor(color)}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.25"
          fill="none"
        />
      )}
    </svg>
  );
}

function checkColor(hex: string) {
  const alpha = colorAlpha(hex);
  const linear = (start: number) => {
    const value = (Number.parseInt(hex.slice(start, start + 2), 16) / 255) * alpha + 0.9 * (1 - alpha);
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  return luminance > 0.179 ? 'black' : 'white';
}
