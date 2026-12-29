import type { Shape } from '@icon-studio/core/browser';
import { EyeIcon, EyeOffIcon, RadiusIcon } from 'lucide-react';
import { useContext, useRef } from 'react';
import type { ReactNode } from 'react';

import { IconButton, NumericField, SelectField, SliderCommitContext } from '#components/controls';
import { Property } from '#components/variables';
import type { ShapeChange } from '#studio/shape';

export interface ShapeProps {
  readonly shape: Shape;
  readonly onChange: (change: ShapeChange) => void;
}

export function ShapeSize({ shape, onChange }: ShapeProps) {
  if (shape.type === 'path') {
    return null;
  }
  return (
    <div className="grid gap-2.5 border-t px-4 py-3">
      <h3 className="text-sm font-semibold">Dimensions</h3>
      <div className="grid grid-cols-2 gap-2">
        {(['width', 'height'] as const).map((property) => {
          const label = property === 'width' ? 'Width' : 'Height';
          return (
            <Property compact key={property} name={`shape.${property}`} label={label}>
              <NumericField
                compact
                label={label.slice(0, 1)}
                ariaLabel={label}
                value={shape[property]}
                min={0.1}
                step={0.1}
                max={16_384}
                onChange={(value) => onChange({ property, value })}
              />
            </Property>
          );
        })}
      </div>
      {shape.type === 'rectangle' && (
        <Property compact name="shape.radius" label="Corner Radius">
          <div className="grid grid-cols-2 items-center gap-2">
            <span className="text-[13px] font-medium">Corner Radius</span>
            <NumericField
              compact
              label="Corner Radius"
              icon={<RadiusIcon className="size-4" aria-hidden="true" />}
              value={shape.radius ?? 0}
              min={0}
              max={Math.max(shape.radius ?? 0, Math.min(shape.width, shape.height) / 2)}
              step={0.5}
              onChange={(value) => onChange({ property: 'radius', value })}
            />
          </div>
        </Property>
      )}
    </div>
  );
}

export function ShapePaintRow({
  shape,
  property,
  onChange,
  children,
  action,
}: ShapeProps & {
  readonly property: 'fill-opacity' | 'stroke-opacity';
  readonly children: ReactNode;
  readonly action?: ReactNode;
}) {
  const opacity = shape.paint?.[property] ?? '1';
  const percent = Math.min(100, Number.parseFloat(opacity) * (opacity.endsWith('%') ? 1 : 100));
  const name = property === 'fill-opacity' ? 'Fill' : 'Stroke';
  const previous = useRef(100);
  const commit = useContext(SliderCommitContext);
  return (
    <div className="flex items-center gap-1.5">
      <div className="min-w-0 flex-1">{children}</div>
      <div className="w-21">
        <Property compact name={`shape.paint.${property}`} label={name + ' Opacity'}>
          <NumericField
            compact
            label=""
            ariaLabel={name + ' Opacity'}
            unit="%"
            value={percent}
            min={0}
            max={100}
            onChange={(value) => onChange({ property, value })}
          />
        </Property>
      </div>
      <IconButton
        label={(percent ? 'Hide ' : 'Show ') + name}
        onClick={() => {
          if (percent) {
            previous.current = percent;
          }
          onChange({ property, value: percent ? 0 : previous.current });
          commit();
        }}
      >
        {percent ? <EyeIcon aria-hidden="true" /> : <EyeOffIcon aria-hidden="true" />}
      </IconButton>
      {action}
    </div>
  );
}

export function ShapeFill({ shape, onChange, children }: ShapeProps & { readonly children: ReactNode }) {
  return (
    <div className="grid gap-2.5 border-t px-4 py-3">
      <div className="flex min-h-6.5 items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Fill</h3>
        {shape.type === 'path' && shape.paint?.fill !== 'none' && (
          <Property compact name="shape.paint.fill-rule" label="Fill Rule">
            <SelectField
              hideLabel
              label="Fill Rule"
              value={shape.paint?.['fill-rule'] ?? 'nonzero'}
              options={[
                { value: 'nonzero', label: 'Nonzero' },
                { value: 'evenodd', label: 'Even-Odd' },
              ]}
              onChange={(value) => onChange({ property: 'fill-rule', value })}
            />
          </Property>
        )}
      </div>
      {shape.paint?.fill === 'none' ? (
        children
      ) : (
        <ShapePaintRow shape={shape} property="fill-opacity" onChange={onChange}>
          {children}
        </ShapePaintRow>
      )}
    </div>
  );
}
