import { interpolateColor } from '@icon-studio/core/browser';
import type { FillSpec } from '@icon-studio/core/browser';

export type Gradient = Extract<FillSpec, { type: 'gradient' }>;
type Stop = Gradient['stops'][number];
export const MaxStops = 8;
export const MinStops = 2;

export interface GradientChange {
  readonly fill: Gradient;
  readonly selected: number;
  /** Previous index of each stop, or null for a new color. Links follow stops across edits. */
  readonly sources: ReadonlyArray<number | null>;
}

export function gradientPaint({ stops, angle = 180 }: Gradient, direction = angle + 'deg') {
  const colors = stops
    .toSorted((a, b) => a.offset - b.offset)
    .map(({ color, offset }) => color + ' ' + offset * 100 + '%');
  return 'linear-gradient(' + direction + ', ' + colors.join(', ') + ')';
}

function offsetAt(position: number) {
  return Math.min(1, Math.max(0, Math.round(position * 10_000) / 10_000));
}

function sample(stops: ReadonlyArray<Stop>, offset: number) {
  const left = stops.findLast((stop) => stop.offset <= offset);
  const right = stops.find((stop) => stop.offset > offset);
  if (!left || !right) {
    return (left ?? right)?.color ?? '#FFFFFF';
  }
  const amount = (offset - left.offset) / (right.offset - left.offset);
  return interpolateColor(left.color, right.color, amount);
}

export type GradientEdit =
  | { type: 'angle'; angle: number }
  | { type: 'reverse' }
  | { type: 'remove' }
  | { type: 'move'; offset: number }
  | { type: 'add'; offset?: number };

export function editGradient(fill: Gradient, selected: number, edit: GradientEdit): GradientChange {
  const stops: Array<{ stop: Stop; source: number | null }> = fill.stops.map((stop, source) => ({ stop, source }));
  let active = stops[selected];
  let angle = fill.angle ?? 180;
  stops.sort((a, b) => a.stop.offset - b.stop.offset);
  switch (edit.type) {
    case 'angle':
      angle = edit.angle;
      break;
    case 'reverse':
      stops.reverse();
      for (const item of stops) {
        item.stop = { ...item.stop, offset: Number((1 - item.stop.offset).toFixed(12)) };
      }
      break;
    case 'move':
      if (active) {
        active.stop = { ...active.stop, offset: offsetAt(edit.offset) };
      }
      break;
    case 'remove':
      if (active && stops.length > MinStops) {
        const index = stops.indexOf(active);
        stops.splice(index, 1);
        active = stops[index] ?? stops[index - 1];
      }
      break;
    case 'add': {
      if (stops.length >= MaxStops) {
        break;
      }
      // The toolbar adds a stop in the largest gap, including space beyond the endpoints.
      const offsets = [0, ...stops.map((item) => item.stop.offset), 1];
      let gap = 0;
      let middle = 0;
      for (const [i, end] of offsets.entries()) {
        const start = offsets[i - 1] ?? 0;
        if (end - start > gap) {
          gap = end - start;
          middle = start + gap / 2;
        }
      }
      const offset = offsetAt(edit.offset ?? middle);
      const color = sample(
        stops.map((item) => item.stop),
        offset,
      );
      active = { stop: { offset, color }, source: null };
      stops.push(active);
      break;
    }
  }
  stops.sort((a, b) => a.stop.offset - b.stop.offset);
  return {
    fill: { type: 'gradient', angle, stops: stops.map((item) => item.stop) },
    selected: active ? stops.indexOf(active) : 0,
    sources: stops.map((item) => item.source),
  };
}
