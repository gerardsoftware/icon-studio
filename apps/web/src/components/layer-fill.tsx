import { listSvgStyles } from '@icon-studio/core/browser';
import type { FillSpec } from '@icon-studio/core/browser';
import { formatColor, parseColor } from '@ui-sdk/core/color';
import { Popover, PopoverTrigger } from '@ui-sdk/react/popover';
import { ChevronDownIcon, ImageIcon, PlusIcon } from 'lucide-react';
import { useContext, useState } from 'react';
import type { Dispatch } from 'react';

import { Checkerboard, ColorEditor, ColorPopoverContent } from '#components/color-editor';
import { fieldLabel, IconButton, numeric, NumericField, Segmented } from '#components/controls';
import { ShapeSize, ShapeFill } from '#components/shape-properties';
import { ShapeStroke } from '#components/shape-stroke';
import { readEditableShape } from '#studio/shape';
import type { ShapeChange } from '#studio/shape';
import { GradientEditor } from '#components/gradient-editor';
import { gradientPaint } from '#studio/gradient';
import { Button } from '#components/ui/button';
import {
  dispatchStyle,
  Property,
  StyleTargets,
  useVariableColor,
  VariableColor,
  VariablesContext,
} from '#components/variables';
import { darkOverrides } from '#studio/dark';
import { cn } from '#lib/utils';
import type { StudioAction, StyleTarget } from '#studio/state';

export interface SvgSource {
  readonly layer: number;
  readonly svg: string;
}

interface FillProps {
  readonly index: number;
  readonly mixed?: boolean | undefined;
  readonly hasSource: boolean;
  readonly sources: ReadonlyArray<SvgSource>;
  readonly dispatch: Dispatch<StudioAction>;
  readonly fill: FillSpec | undefined;
  readonly onChange: (fill: FillSpec | undefined) => void;
}

interface Paint {
  readonly property: ReturnType<typeof listSvgStyles>[number]['property'];
  readonly value: string;
  readonly targets: Array<Required<StyleTarget>>;
}

/** A group color updates matching path attributes together, even if their indexes differ. */
function collectPaints(sources: ReadonlyArray<SvgSource>, grouped: boolean) {
  const fields = new Map<string, Paint>();
  for (const { layer, svg } of sources) {
    for (const [index, field] of listSvgStyles(svg).entries()) {
      const { property, value } = field;
      const parsed =
        property === 'stroke-width'
          ? undefined
          : parseColor(value.toLowerCase() === 'currentcolor' ? '#000000' : value);
      if (
        !parsed &&
        !(
          property === 'stroke-width' &&
          /^(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?(?:px|%)?$/.test(value) &&
          Number.isFinite(Number.parseFloat(value))
        )
      ) {
        continue;
      }
      const paint = parsed ? formatColor(parsed, 'hex').toUpperCase() : value;
      const key = grouped ? property + ':' + paint : String(index);
      const entry = fields.get(key) ?? { property, value: paint, targets: [] };
      entry.targets.push({ layer, field: index, svg });
      fields.set(key, entry);
    }
  }
  return [...fields.values()];
}

function StrokeWidth({ paint, dispatch }: { readonly paint: Paint; readonly dispatch: Dispatch<StudioAction> }) {
  const members = useContext(StyleTargets);
  const [adjusting, setAdjusting] = useState(false);
  const first = paint.targets[0];
  if (!first) {
    return null;
  }
  const { layer, field: index, svg } = first;
  const width = Number.parseFloat(paint.value);
  function change(next: number) {
    dispatchStyle(dispatch, members, { type: 'set-stroke-width', layer, index, width: next, svg });
  }
  return (
    <Property name={`svg.${index}`} label="Stroke Width">
      {width === 0 && !adjusting ? (
        <div className="flex items-center justify-between">
          <span className={fieldLabel}>Stroke</span>
          <IconButton
            label="Add Stroke"
            onClick={() => {
              change(16);
              dispatch({ type: 'commit-history' });
            }}
          >
            <PlusIcon aria-hidden="true" />
          </IconButton>
        </div>
      ) : (
        <NumericField
          slider
          label="Stroke Width"
          unit={paint.value.endsWith('%') ? '%' : ''}
          value={width}
          min={0}
          max={Math.max(100, width)}
          step={0.5}
          onChange={(next) => {
            setAdjusting(true);
            change(next);
          }}
          onCommit={() => setAdjusting(false)}
        />
      )}
    </Property>
  );
}

export function LayerFill(props: FillProps) {
  const members = useContext(StyleTargets);
  const context = useContext(VariablesContext);
  const state = context?.state;
  const layer = state?.config.recipe.layers?.[props.index];
  const shape =
    !members && state?.design === 'default' && layer && layer.type !== 'group'
      ? readEditableShape(layer, state.files)
      : undefined;
  const editShape = (change: ShapeChange) => props.dispatch({ type: 'edit-shape', index: props.index, change });
  const fields = collectPaints(props.sources, Boolean(members));
  const fills = fields.filter((field) => field.property === 'fill' || field.property === 'stop-color');
  const strokes = fields.filter((field) => field.property === 'stroke' || field.property === 'stroke-width');
  const source = !props.mixed && (!props.fill || props.fill.type === 'none');
  const paints = source ? fills.slice(1) : [];
  const visibleStroke = strokes.some(
    (field) => field.property === 'stroke-width' && Number.parseFloat(field.value) > 0,
  );
  const rest = [
    ...paints,
    ...strokes.filter((field) => field.property === 'stroke-width' || (source && visibleStroke)),
  ];
  const primary = source ? fills[0] : undefined;
  const overrides = context && darkOverrides(context.state.config);
  const dark = context?.state.design === 'dark';
  const restoreMode =
    primary &&
    (members ?? [{ layer: props.index }]).some(({ layer }) =>
      dark ? overrides?.layers[layer]?.includes('fill') : context?.changed.get(layer)?.has('fill'),
    );
  const counts = new Map<string, number>();
  if (primary) {
    counts.set(primary.property, 1);
  }
  const picker = (
    <StyleTargets value={primary && members ? primary.targets : members}>
      <FillPicker
        compact={!!shape}
        {...props}
        primary={primary}
        sourceColor={fills[0]?.value}
        onRestoreMode={
          restoreMode
            ? () =>
                dispatchStyle(props.dispatch, members, {
                  type: dark ? 'inherit-property' : 'reset-property',
                  property: 'fill',
                  index: props.index,
                })
            : undefined
        }
      />
    </StyleTargets>
  );
  const width = strokes.find((paint) => paint.property === 'stroke-width');
  const weightTarget = width?.targets[0];
  const stroke = strokes.find((paint) => paint.property === 'stroke');
  const colorTarget = stroke?.targets[0];
  if (shape) {
    return (
      <>
        <ShapeSize shape={shape} onChange={editShape} />
        <ShapeFill shape={shape} onChange={editShape}>
          {picker}
        </ShapeFill>
        {width && weightTarget && shape.paint?.stroke !== 'none' && (
          <ShapeStroke
            shape={shape}
            onChange={editShape}
            weight={width.value}
            field={weightTarget.field}
            onWeight={(weight) =>
              props.dispatch({
                type: 'set-stroke-width',
                layer: props.index,
                index: weightTarget.field,
                width: weight,
                svg: weightTarget.svg,
              })
            }
          >
            {source && stroke && colorTarget ? (
              <Property compact name={`svg.${colorTarget.field}`} label="Stroke">
                <VariableColor
                  compact
                  label="Stroke"
                  value={stroke.value}
                  target={{ layer: props.index, slot: 'svg', index: colorTarget.field }}
                  svg={colorTarget.svg}
                />
              </Property>
            ) : (
              <span className="text-xs text-muted-foreground">{source ? 'Source' : 'Layer Fill'}</span>
            )}
          </ShapeStroke>
        )}
      </>
    );
  }
  return (
    <div className="grid gap-2.5 border-t px-4 py-3">
      {picker}
      {rest.map((paint) => {
        const first = paint.targets[0];
        if (!first) {
          return null;
        }
        const { layer, field: index, svg } = first;
        const { property, value } = paint;
        const n = (counts.get(property) ?? 0) + 1;
        counts.set(property, n);
        const label =
          (property === 'stroke' ? 'Stroke' : property === 'stop-color' ? 'Stop' : 'Color') + (n > 1 ? ' ' + n : '');
        return (
          <StyleTargets key={layer + ':' + index} value={members ? paint.targets : undefined}>
            {property === 'stroke-width' ? (
              <StrokeWidth paint={paint} dispatch={props.dispatch} />
            ) : (
              <Property label={label} name={`svg.${index}`}>
                <VariableColor label={label} value={value} target={{ layer, slot: 'svg', index }} svg={svg} />
              </Property>
            )}
          </StyleTargets>
        );
      })}
    </div>
  );
}

/** Keep one popover mounted while switching between source colors and layer-wide paint. */
function FillPicker(
  props: FillProps & {
    readonly compact: boolean;
    readonly primary: Paint | undefined;
    readonly sourceColor: string | undefined;
    readonly onRestoreMode: (() => void) | undefined;
  },
) {
  const members = useContext(StyleTargets);
  const [selected, select] = useState(0);
  const { index: layer, fill, primary, mixed, hasSource } = props;
  const mode = mixed ? 'mixed' : (fill?.type ?? 'none');
  const first = primary?.targets[0];
  const stops = fill?.type === 'gradient' ? fill.stops : undefined;
  const index = stops ? Math.min(selected, stops.length - 1) : 0;
  const value = fill?.type === 'solid' ? fill.color : (stops?.[index]?.color ?? primary?.value);
  const gradient = fill?.type === 'gradient' ? fill : undefined;
  const color = useVariableColor({
    label: 'Fill',
    value: value ?? '#FFFFFF',
    target: first
      ? { layer: first.layer, slot: 'svg', index: first.field }
      : gradient
        ? { layer, slot: 'stop', index }
        : { layer, slot: 'fill' },
    ...(first && { svg: first.svg }),
  });
  const sourceLabel = hasSource ? (props.sources.length ? 'Source' : 'Image') : 'None';
  const choices = [
    { value: 'none', label: sourceLabel },
    { value: 'solid', label: 'Solid' },
    { value: 'gradient', label: 'Gradient' },
  ] as const;
  const selector = (
    <Segmented
      isFullWidth
      label="Fill Type"
      value={mode}
      options={choices}
      onChange={(next) => {
        if (next === mode || next === 'mixed') {
          return;
        }
        select(0);
        const start = stops?.[0]?.color ?? value ?? props.sourceColor ?? '#FFFFFF';
        if (next === 'none') {
          props.onChange(hasSource ? undefined : { type: 'none' });
        } else if (next === 'solid') {
          props.onChange({ type: 'solid', color: start });
        } else {
          props.onChange({
            type: 'gradient',
            angle: 180,
            stops: [
              { offset: 0, color: start },
              { offset: 1, color: start === '#9DB8FF' ? '#FFFFFF' : '#9DB8FF' },
            ],
          });
        }
      }}
    />
  );
  return (
    <Property compact={props.compact} name={first ? `svg.${first.field}` : 'fill'} label="Fill">
      <div className={props.compact ? 'grid min-w-0' : 'grid grid-cols-[6.25rem_minmax(0,1fr)] items-center gap-2.5'}>
        {!props.compact && <span className="text-sm font-semibold">Fill</span>}
        <Popover>
          <PopoverTrigger
            render={
              <Button
                variant="outline"
                className={cn('min-w-0 justify-start gap-2', props.compact && 'h-8 rounded-md bg-control px-2')}
              />
            }
            aria-label="Layer Fill"
          >
            {value ? (
              <span className={cn('size-4 shrink-0 overflow-hidden rounded-sm border', Checkerboard)}>
                <span className="block size-full" style={{ background: gradient ? gradientPaint(gradient) : value }} />
              </span>
            ) : (
              <ImageIcon aria-hidden="true" />
            )}
            <span className={cn('truncate text-[13px]', !gradient && value && !color?.displayName && numeric)}>
              {mixed ? 'Mixed' : gradient ? 'Linear Gradient' : (color?.displayName ?? value ?? sourceLabel)}
            </span>
            {!props.compact && (
              <ChevronDownIcon aria-hidden="true" className="ml-auto size-3.5 text-muted-foreground" />
            )}
          </PopoverTrigger>
          <ColorPopoverContent title="Layer Fill">
            {color && value ? (
              <ColorEditor
                value={value}
                {...color}
                footer={
                  props.onRestoreMode && (
                    <Button size="sm" variant="ghost" onClick={props.onRestoreMode}>
                      Restore Layer Fill
                    </Button>
                  )
                }
              >
                {selector}
                {gradient && (
                  <GradientEditor
                    fill={gradient}
                    selected={index}
                    onSelect={select}
                    onChange={({ fill, sources }) =>
                      dispatchStyle(props.dispatch, members, {
                        type: 'update-layer',
                        index: layer,
                        patch: { fill },
                        stopSources: sources,
                      })
                    }
                    onCommit={color.onCommit}
                    layer
                  />
                )}
              </ColorEditor>
            ) : (
              <div className="grid gap-2 p-3">
                {selector}
                <p className="text-xs text-muted-foreground">
                  {mixed
                    ? 'Choose one fill for all selected layers.'
                    : 'Choose Solid or Gradient to recolor the artwork.'}
                </p>
              </div>
            )}
          </ColorPopoverContent>
        </Popover>
      </div>
    </Property>
  );
}
