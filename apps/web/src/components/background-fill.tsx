import { defaultFallback } from '#studio/colors';
import { AllTargets, backgroundAlpha, getBackgroundColors, isTargetEnabled } from '@icon-studio/core/browser';
import { convertColor, formatColor, parseColor } from '@ui-sdk/core/color';
import { Popover, PopoverTrigger } from '@ui-sdk/react/popover';
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { useState } from 'react';
import type { Dispatch } from 'react';

import { Checkerboard, ColorEditor, ColorPopoverContent } from '#components/color-editor';
import { Segmented, fieldLabel, numeric } from '#components/controls';
import { GradientEditor } from '#components/gradient-editor';
import { Assignments } from '#engine/assignments';
import { gradientPaint } from '#studio/gradient';
import type { Gradient } from '#studio/gradient';
import { Button } from '#components/ui/button';
import { useVariableColor } from '#components/variables';
import { cn } from '#lib/utils';
import { darkOverrides } from '#studio/dark';
import type { StudioAction, StudioState } from '#studio/state';

interface BackgroundProps {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
}

const FillOptions = [
  { value: 'solid', label: 'Solid' },
  { value: 'gradient', label: 'Gradient' },
] as const;
const DarkFillOptions = [{ value: 'inherit', label: 'Inherit' }, ...FillOptions] as const;
type FillMode = (typeof DarkFillOptions)[number]['value'];

export function toHex(color: string) {
  const parsed = parseColor(color);
  return parsed ? formatColor(parsed, 'hex').toUpperCase() : color;
}

/** A new gradient keeps the original color at the top and shifts just the lightness of the bottom stop. */
export function secondStop(top: string) {
  const parsed = parseColor(top);
  if (!parsed) {
    return top;
  }
  const color = convertColor(parsed, 'oklch');
  const [lightness, chroma, hue] = color.coords;
  const level = lightness ?? 0;
  const shift = 0.18;
  return formatColor(
    { ...color, coords: [level < 0.4 ? level + shift : level - shift, chroma, hue] },
    'hex',
  ).toUpperCase();
}

export function BackgroundFill({ state, dispatch }: BackgroundProps) {
  const { config, design } = state;
  const isDark = design === 'dark';
  const inherited = isDark && !darkOverrides(config).background;
  const surface = (isDark && !inherited ? config.dark : undefined) ?? config;
  const alpha = backgroundAlpha(surface.recipe.background);
  const [editingFallback, setEditingFallback] = useState(false);
  const fallback = alpha !== 'opaque' && !inherited && editingFallback;
  const implicit = !surface.fallback && !surface.assets?.fallback;
  const canSetFallback =
    !fallback &&
    !inherited &&
    (!implicit ||
      AllTargets.some(
        (target) =>
          isTargetEnabled(config, target) &&
          Assignments[target].some(({ slot, opaque }) => {
            const assigned =
              config.targets?.[target]?.[slot] ??
              (slot === 'dark' ? undefined : (config.targets?.[target]?.variant ?? 'default'));
            return opaque && assigned === (state.variantId ?? 'default');
          }),
      ));
  const background = fallback ? (surface.fallback ?? defaultFallback(config, isDark)) : surface.recipe.background;
  const imported = fallback
    ? (surface.assets?.fallback ?? (implicit && isDark ? config.assets?.background : undefined))
    : surface.assets?.background;
  const original = surface.recipe.background;
  const firstColor = getBackgroundColors(original)[0];
  const originalGradient = original && 'stops' in original ? original : undefined;
  const [first, last] = getBackgroundColors(background);
  const top = toHex(first);
  const bottom = toHex(last);
  const [selected, select] = useState(0);
  // A two-color shorthand can temporarily have matching colors during a drag.
  const [editingPair, setEditingPair] = useState(false);
  const linkedGradient = config.colorVariables?.some((variable) =>
    variable.bindings.some(
      (binding) =>
        !!binding.fallback === fallback &&
        binding.design === design &&
        (binding.slot === 'top' || binding.slot === 'bottom'),
    ),
  );
  const explicit = background && 'stops' in background ? background : undefined;
  const gradient: Gradient | undefined =
    explicit ??
    (editingPair || top !== bottom || linkedGradient
      ? {
          type: 'gradient',
          angle: 180,
          stops: [
            { offset: 0, color: top },
            { offset: 1, color: bottom },
          ],
        }
      : undefined);
  const mode: FillMode = inherited ? 'inherit' : gradient ? 'gradient' : 'solid';
  const index = gradient ? Math.min(selected, gradient.stops.length - 1) : 0;
  const value = gradient?.stops[index]?.color ?? top;
  const color = useVariableColor({
    label: gradient ? 'Stop ' + (index + 1) : 'Fill',
    value,

    target:
      explicit && gradient
        ? { slot: 'background-stop', index, fallback }
        : { fallback, slot: gradient ? (index === 0 ? 'top' : 'bottom') : 'background' },
  });

  function changeMode(next: FillMode) {
    if (next === mode && !imported) {
      return;
    }
    select(0);
    setEditingPair(false);
    if (next === 'inherit') {
      dispatch({ type: 'inherit-background' });
      return;
    }
    dispatch({
      type: 'set-background',
      fallback,
      ...(next === 'gradient' && gradient && { stopSources: gradient.stops.map((_, i) => i) }),
      background:
        next === 'solid'
          ? { colors: [value, value] }
          : (gradient ?? {
              type: 'gradient',
              angle: 180,
              stops: [
                { offset: 0, color: top },
                { offset: 1, color: secondStop(top) },
              ],
            }),
    });
    dispatch({ type: 'commit-history' });
  }

  const selector = (
    <>
      {fallback && (
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Back to Fill"
            onClick={() => {
              select(0);
              setEditingPair(false);
              setEditingFallback(false);
            }}
          >
            <ChevronLeftIcon />
          </Button>
          <span className="flex-1 text-[13px] font-medium">Fallback Fill</span>
          <Button variant="ghost" size="xs" disabled={!!implicit} onClick={() => dispatch({ type: 'reset-fallback' })}>
            Reset
          </Button>
        </div>
      )}
      <Segmented
        isFullWidth
        label={fallback ? 'Fallback Fill' : 'Fill Type'}
        value={mode}
        options={isDark && !fallback ? DarkFillOptions : FillOptions}
        onChange={changeMode}
        className="min-w-0"
      />
    </>
  );
  return (
    <div className="grid grid-cols-[6.25rem_minmax(0,1fr)] items-center gap-2.5">
      <span className={fieldLabel}>Fill</span>
      <Popover
        onOpenChange={(open) => {
          setEditingPair(open && !explicit && top !== bottom);
          if (!open) {
            setEditingFallback(false);
          }
        }}
      >
        <PopoverTrigger
          disabled={design === 'mono'}
          aria-label="Fill"
          render={<Button variant="outline" className="min-w-0 justify-start gap-2" />}
        >
          <span className={cn('size-4 shrink-0 overflow-hidden rounded-sm border', Checkerboard)}>
            <span
              className="block size-full"
              style={{
                background: fallback
                  ? originalGradient
                    ? gradientPaint(originalGradient)
                    : firstColor
                  : gradient
                    ? gradientPaint(gradient)
                    : top,
              }}
            />
          </span>
          <span className={cn('truncate text-[13px]', mode === 'solid' && !color?.displayName && numeric)}>
            {inherited
              ? 'Inherit'
              : fallback
                ? originalGradient
                  ? 'Linear Gradient'
                  : alpha === 'clear'
                    ? 'Transparent'
                    : firstColor
                : imported
                  ? 'Imported SVG'
                  : gradient
                    ? 'Linear Gradient'
                    : (color?.displayName ?? top)}
          </span>
          <ChevronDownIcon className="ml-auto size-3.5 text-muted-foreground" aria-hidden="true" />
        </PopoverTrigger>
        <ColorPopoverContent title="Background Fill">
          {color && (
            <ColorEditor
              value={value}
              opaqueOnly={fallback}
              onChange={color.onChange}
              onCommit={color.onCommit}
              palette={color.palette}
              footer={
                canSetFallback && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="justify-start px-1 text-xs"
                    disabled={alpha === 'opaque'}
                    title={alpha === 'opaque' ? 'Used when the background is translucent or transparent' : undefined}
                    onClick={() => {
                      select(0);
                      setEditingPair(false);
                      setEditingFallback(true);
                    }}
                  >
                    Fallback Fill
                    <span className="ml-auto text-muted-foreground">
                      {implicit
                        ? isDark && backgroundAlpha(config.recipe.background) === 'opaque'
                          ? 'Default'
                          : 'White'
                        : 'Custom'}
                    </span>
                    <ChevronRightIcon className="text-muted-foreground" />
                  </Button>
                )
              }
            >
              {selector}
              {inherited && <p className="text-xs text-muted-foreground">Editing this fill overrides Default.</p>}
              {gradient && (
                <GradientEditor
                  fill={gradient}
                  selected={index}
                  onSelect={select}
                  onChange={({ fill, sources }) =>
                    dispatch({ type: 'set-background', fallback, background: fill, stopSources: sources })
                  }
                  onCommit={color.onCommit}
                />
              )}
              {imported && (
                <p className="text-xs text-muted-foreground">Editing this fill replaces the imported SVG background.</p>
              )}
            </ColorEditor>
          )}
        </ColorPopoverContent>
      </Popover>
    </div>
  );
}
