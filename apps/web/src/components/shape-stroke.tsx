import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '@ui-sdk/react/popover';
import { MinusIcon, PlusIcon, SlidersHorizontalIcon } from 'lucide-react';
import { useContext, useState } from 'react';
import type { ReactNode } from 'react';

import {
  fieldLabel,
  IconButton,
  NumericField,
  Segmented,
  SelectField,
  SliderCommitContext,
} from '#components/controls';
import { ShapePaintRow } from '#components/shape-properties';
import type { ShapeProps } from '#components/shape-properties';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/ui/tooltip';
import { Property } from '#components/variables';
import { CanvasPoints } from '#studio/canvas-geometry';
import { listClosures } from '#studio/pencil-points';

const Positions = [
  { value: 'inside', label: 'Inside' },
  { value: 'center', label: 'Center' },
  { value: 'outside', label: 'Outside' },
] as const;
const Caps = ['butt', 'round', 'square'] as const;
const Joins = ['miter', 'round', 'bevel'] as const;

interface StrokeProps extends ShapeProps {
  readonly weight: string;
  readonly field: number;
  readonly onWeight: (value: number) => void;
  readonly children: ReactNode;
}

export function ShapeStroke({ shape, weight: rawWeight, field, onChange, onWeight, children }: StrokeProps) {
  const commit = useContext(SliderCommitContext);
  const [adjusting, setAdjusting] = useState(false);
  const weight = Number.parseFloat(rawWeight);
  const percent = rawWeight.endsWith('%');
  const visible = weight > 0 || adjusting;
  const open = shape.type === 'path' && listClosures(shape.d).includes('O');
  const span = shape.viewBox ? Math.max(shape.viewBox[2], shape.viewBox[3]) : CanvasPoints;
  const step = weight > 0 && weight < 0.01 ? weight : span <= 128 ? 0.1 : 0.5;
  const name = `svg.${field}`;
  const toggle = (
    <IconButton
      label={visible ? 'Remove Stroke' : 'Add Stroke'}
      onClick={() => {
        setAdjusting(false);
        onWeight(visible ? 0 : percent ? 1 : Math.max(1, Math.round(span / 64)));
        commit();
      }}
    >
      {visible ? <MinusIcon aria-hidden="true" /> : <PlusIcon aria-hidden="true" />}
    </IconButton>
  );
  return (
    <div className="grid gap-2.5 border-t px-4 py-3">
      <div className="flex min-h-6.5 items-center justify-between">
        <h3 className="text-sm font-semibold">Stroke</h3>
        {!visible && (
          <Property compact name={name} label="Stroke Weight">
            {toggle}
          </Property>
        )}
      </div>
      {visible && (
        <>
          <ShapePaintRow shape={shape} onChange={onChange} property="stroke-opacity" action={toggle}>
            {children}
          </ShapePaintRow>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
            <div className="grid gap-1.5">
              <span className="text-xs text-muted-foreground">Position</span>
              {open ? (
                <span
                  className="flex h-8 items-center rounded-md bg-muted px-2 text-[13px] text-muted-foreground"
                  title="Open Paths Use Centered Strokes"
                >
                  Center
                </span>
              ) : (
                <Property compact name="shape.strokePosition" label="Stroke Position">
                  <SelectField
                    hideLabel
                    label="Stroke Position"
                    value={shape.strokePosition ?? 'center'}
                    options={Positions}
                    onChange={(value) => onChange({ property: 'strokePosition', value })}
                  />
                </Property>
              )}
            </div>
            <div className="grid gap-1.5">
              <span className="text-xs text-muted-foreground">Weight</span>
              <Property compact name={name} label="Stroke Weight">
                <NumericField
                  compact
                  label="Stroke Weight"
                  icon={
                    <svg aria-hidden="true" className="size-4" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M1 2h14v1H1zm0 4h14v2H1zm0 5h14v3H1z" />
                    </svg>
                  }
                  unit={percent ? '%' : ''}
                  value={weight}
                  min={0}
                  max={Math.max(100, span, weight)}
                  step={step}
                  onChange={(value) => {
                    setAdjusting(true);
                    onWeight(value);
                  }}
                  onCommit={() => setAdjusting(false)}
                />
              </Property>
            </div>
            <StrokeSettings shape={shape} weight={weight} onChange={onChange} openPath={open} />
          </div>
          {open && <EndPoints shape={shape} onChange={onChange} label="End Points" />}
        </>
      )}
    </div>
  );
}

function StrokeSettings({
  shape,
  onChange,
  weight,
  openPath,
}: ShapeProps & { readonly weight: number; readonly openPath: boolean }) {
  const commit = useContext(SliderCommitContext);
  const pattern = shape.paint?.['stroke-dasharray'];
  const dashes =
    pattern && pattern !== 'none'
      ? pattern
          .trim()
          .split(/[\s,]+/)
          .map(Number)
      : [];
  const dash = dashes[0] ?? Number((weight * 3).toFixed(2));
  const gap = dashes[1] ?? dashes[0] ?? Number((weight * 2).toFixed(2));
  const style = dashes.length > 2 ? 'custom' : dashes.length ? 'dashed' : 'solid';
  function setPattern(value: ReadonlyArray<number>) {
    onChange({ property: 'stroke-dasharray', value });
    commit();
  }
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={<Button variant="ghost" size="icon-sm" className="h-8" aria-label="Advanced Stroke Settings" />}
            />
          }
        >
          <SlidersHorizontalIcon aria-hidden="true" />
        </TooltipTrigger>
        <TooltipContent>Advanced Stroke Settings</TooltipContent>
      </Tooltip>
      <PopoverContent
        side="left"
        sideOffset={10}
        align="start"
        className="z-50 grid w-80 max-w-[calc(100vw-1.5rem)] gap-3 rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg outline-none"
      >
        <PopoverTitle className="text-sm font-semibold">Stroke Settings</PopoverTitle>
        <Property compact name="shape.paint.stroke-dasharray" label="Stroke Style">
          <Segmented
            isFullWidth
            label="Stroke Style"
            options={[
              { value: 'solid', label: 'Solid' },
              { value: 'dashed', label: 'Dashed' },
              { value: 'custom', label: 'Custom' },
            ]}
            value={style}
            onChange={(next) => {
              if (style !== next) {
                setPattern(next === 'solid' ? [] : next === 'custom' ? [dash, gap, weight, gap] : [dash, gap]);
              }
            }}
          />
        </Property>
        {style === 'custom' && <DashPattern lengths={dashes} onChange={setPattern} />}
        {style === 'dashed' && (
          <div className="grid grid-cols-2 gap-2">
            {[dash, gap].map((length, i) => (
              <NumericField
                compact
                key={i}
                label={i === 0 ? 'Dash' : 'Gap'}
                value={length}
                min={i === 0 ? 0 : 0.1}
                max={Math.max(16_384, length)}
                step={0.1}
                onChange={(value) => onChange({ property: 'stroke-dasharray', value: [dash, gap].with(i, value) })}
              />
            ))}
          </div>
        )}
        {style !== 'solid' && !openPath && <EndPoints shape={shape} onChange={onChange} label="Dash Cap" />}
        {(shape.type === 'path' || (shape.type === 'rectangle' && !shape.radius)) && (
          <StrokeChoice
            property="stroke-linejoin"
            label="Join"
            options={Joins}
            selected={shape.paint?.['stroke-linejoin'] ?? 'miter'}
            onSelect={(value) => onChange({ property: 'stroke-linejoin', value })}
            icon={(value) => <path d="M5 21V6h16" strokeWidth="8" strokeLinejoin={value} />}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function DashPattern({
  lengths,
  onChange,
}: {
  readonly lengths: ReadonlyArray<number>;
  readonly onChange: (values: ReadonlyArray<number>) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const values = draft
    ?.trim()
    .split(/\s*,\s*|\s+/)
    .map((value) => (value ? Number(value) : Number.NaN));
  const valid = values?.every((value) => Number.isFinite(value) && value >= 0) && values.some((value) => value > 0);
  function apply() {
    if (valid && values) {
      onChange(values);
    }
    setDraft(undefined);
  }
  return (
    <label className="grid gap-1.5 text-xs text-muted-foreground">
      Dashes
      <Input
        value={draft ?? lengths.join(', ')}
        aria-invalid={draft !== undefined && !valid}
        className="text-foreground"
        onChange={(event) => setDraft(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || (event.key === 'Escape' && draft !== undefined)) {
            event.stopPropagation();
            event.preventDefault();
            if (event.key === 'Escape') {
              setDraft(undefined);
            } else if (valid) {
              apply();
            }
          }
        }}
        onBlur={apply}
      />
      {draft !== undefined && !valid && <span role="alert">Enter dash and gap lengths, such as 6, 4, 2, 4.</span>}
    </label>
  );
}

function EndPoints({ shape, onChange, label }: ShapeProps & { readonly label: string }) {
  return (
    <StrokeChoice
      property="stroke-linecap"
      label={label}
      options={Caps}
      selected={shape.paint?.['stroke-linecap'] ?? 'butt'}
      onSelect={(value) => onChange({ property: 'stroke-linecap', value })}
      icon={(value) => (
        <>
          <path d="M15 2v20" strokeDasharray="2 2" opacity=".6" />
          <path d="M0 12h15" strokeWidth="8" strokeLinecap={value} />
        </>
      )}
    />
  );
}

function StrokeChoice<T extends string>({
  property,
  label,
  options,
  selected,
  onSelect,
  icon,
}: {
  readonly property: 'stroke-linecap' | 'stroke-linejoin';
  readonly label: string;
  readonly options: ReadonlyArray<T>;
  readonly selected: T;
  readonly onSelect: (value: T) => void;
  readonly icon: (value: T) => ReactNode;
}) {
  const kind = property === 'stroke-linecap' ? 'Cap' : 'Join';
  return (
    <Property compact name={`shape.paint.${property}`} label={'Line ' + kind}>
      <div className="grid grid-cols-[6.25rem_minmax(0,1fr)] items-center gap-2.5">
        <span className={fieldLabel}>{label}</span>
        <div role="group" aria-label={label} className="flex rounded-lg border p-0.5">
          {options.map((value) => (
            <IconButton
              key={value}
              className="flex-1"
              label={`${value[0]?.toUpperCase()}${value.slice(1)} ${kind}`}
              active={selected === value}
              onClick={() => onSelect(value)}
            >
              <svg aria-hidden="true" className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                {icon(value)}
              </svg>
            </IconButton>
          ))}
        </div>
      </div>
    </Property>
  );
}
