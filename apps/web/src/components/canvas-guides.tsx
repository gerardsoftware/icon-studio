import { memo } from 'react';

import { cn } from '#lib/utils';
import { CanvasPoints } from '#studio/canvas-geometry';
import type { GuideAxis, LayerBox, SnapGuide, SnapMark } from '#studio/canvas-geometry';

export const RulerWidth = 20;

interface RulerProps {
  readonly size: number;
  readonly axis: GuideAxis;
  readonly offset: number;
  readonly extent: number;
}

// Rulers and artwork share a 1024-unit frame, even on a cropped Android launcher preview.
export const Ruler = memo(function Ruler({ axis, size, offset, extent }: RulerProps) {
  const horizontal = axis === 'x';
  const origin = extent / 2 + offset - size / 2;
  const step = 2 ** Math.ceil(Math.log2((42 * CanvasPoints) / size));
  const pixels = (step * size) / CanvasPoints;
  const first = Math.floor(-origin / pixels);
  const ticks = Array.from({ length: Math.ceil(extent / pixels) + 2 }, (_, i) => i + first);
  const label = horizontal ? 'Drag Down for a Horizontal Guide' : 'Drag Right for a Vertical Guide';
  return (
    <div
      data-guide-axis={horizontal ? 'y' : 'x'}
      title={label}
      aria-label={label}
      className={cn(
        'absolute z-10 overflow-hidden bg-background text-[10px] tabular-nums text-muted-foreground',
        horizontal
          ? 'top-0 inset-x-0 h-5 border-b cursor-row-resize'
          : 'left-0 inset-y-0 w-5 border-r cursor-col-resize',
      )}
    >
      {ticks.map((i) => (
        <div
          key={i}
          className="pointer-events-none absolute origin-top-left"
          style={{
            top: horizontal ? 0 : origin + i * pixels,
            left: horizontal ? origin + i * pixels : RulerWidth,
            width: pixels,
            height: RulerWidth,
            transform: horizontal ? undefined : 'rotate(90deg)',
          }}
        >
          {origin + i * pixels >= RulerWidth && origin + i * pixels < extent - 26 && (
            <span className="absolute left-0.5 top-0">{i * step}</span>
          )}
          {[0, 1, 2, 3, 4, 5, 6, 7].map((j) => (
            <span
              key={j}
              className="absolute bottom-px w-px bg-current opacity-60"
              style={{ left: (j * pixels) / 8, height: j === 0 ? 10 : j === 4 ? 6 : 3 }}
            />
          ))}
        </div>
      ))}
    </div>
  );
});

export function GuideLine({
  guide,
  index,
  active,
  dragging,
}: {
  guide: SnapGuide;
  index: number;
  active: boolean;
  dragging: boolean;
}) {
  const vertical = guide.axis === 'x';
  return (
    <div
      data-guide-axis={guide.axis}
      data-guide-index={index}
      title="Drag to move · Drag back to the ruler to remove"
      className={cn(
        'group absolute',
        vertical
          ? 'h-[300vh] top-1/2 -translate-1/2 w-2 cursor-col-resize'
          : 'w-[300vw] left-1/2 -translate-1/2 h-2 cursor-row-resize',
      )}
      style={{ [vertical ? 'left' : 'top']: guide.position * 100 + '%' }}
    >
      <div
        className={cn(
          'absolute pointer-events-none top-1/2 left-1/2 -translate-1/2',
          vertical ? 'h-full w-px' : 'w-full h-px',
          active || dragging ? 'bg-rose-500' : 'bg-cyan-500 group-hover:bg-rose-500',
        )}
      />
    </div>
  );
}

function contacts(box: LayerBox, guide: SnapGuide) {
  const vertical = guide.axis === 'x';
  const start = vertical ? box.left : box.top;
  const length = vertical ? box.width : box.height;
  const dist = guide.position - start;
  if (Math.min(Math.abs(dist), Math.abs(dist - length), Math.abs(dist - length / 2)) > 0.0001) {
    return [];
  }
  return vertical ? [box.top, box.top + box.height] : [box.left, box.left + box.width];
}

export function SnapLines({
  marks,
  box,
  siblings,
}: {
  marks: ReadonlyArray<SnapMark>;
  box: LayerBox;
  siblings: ReadonlyArray<LayerBox>;
}) {
  return (
    <g stroke="#ff375f" fill="none" className="[&>*]:[vector-effect:non-scaling-stroke]" aria-hidden="true">
      {marks.map((mark) => {
        const { axis, position } = mark;
        const key = axis + position;
        if (axis === 'ring') {
          return <circle key={key} cx={50} cy={50} r={position * 100} />;
        }
        if (axis === 'diagonal') {
          return <path key={key} d={position === 1 ? 'M0 0L100 100' : 'M0 100L100 0'} />;
        }
        const guide = { axis, position };
        const other = siblings.flatMap((item) => contacts(item, guide));
        const points = [...new Set([...contacts(box, guide), ...other])];
        const from = Math.min(...points, other.length ? Infinity : 0) * 100;
        const to = Math.max(...points, other.length ? -Infinity : 1) * 100;
        const x = position * 100;
        return (
          <g key={key} transform={axis === 'y' ? 'matrix(0 1 1 0 0 0)' : undefined}>
            <line x1={x} x2={x} y1={from} y2={to} vectorEffect="non-scaling-stroke" />
            {points.map((p) => (
              <line
                key={p}
                x1={x}
                x2={x}
                y1={p * 100}
                y2={p * 100}
                strokeLinecap="round"
                strokeWidth={5}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </g>
        );
      })}
    </g>
  );
}
