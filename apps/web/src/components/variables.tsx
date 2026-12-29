import { backgroundAlpha, colorAlpha } from '@icon-studio/core/browser';
import { Checkerboard } from '#components/color-editor';
import { Link2Icon, PlusIcon, RotateCcwIcon, Trash2Icon, UnlinkIcon } from 'lucide-react';
import { createContext, useContext, useRef, useState } from 'react';
import type { Dispatch, ReactNode } from 'react';

import { ColorField, IconButton, Section } from '#components/controls';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { cn } from '#lib/utils';
import { monoKeys } from '#studio/mono';
import { darkOverrides } from '#studio/dark';
import { sameBinding } from '#studio/colors';
import type { ColorBinding } from '#studio/colors';
import type { StudioAction, StudioState, StyleTarget, StyleEdit } from '#studio/state';

interface VariableProps {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
}

export const VariablesContext = createContext<
  (VariableProps & { readonly changed: ReadonlyMap<number, ReadonlySet<string>> }) | null
>(null);

export const StyleTargets = createContext<ReadonlyArray<StyleTarget> | undefined>(undefined);

export function dispatchStyle(
  dispatch: Dispatch<StudioAction>,
  targets: ReadonlyArray<StyleTarget> | undefined,
  edit: StyleEdit,
) {
  dispatch(targets ? { type: 'style-range', targets, edit } : edit);
}

/** A linked field follows Default until its value is edited or explicitly unlinked. */
export function Property({
  name,
  label,
  scale,
  compact,
  children,
}: {
  readonly name: string;
  readonly label: string;
  readonly scale?: number;
  readonly compact?: boolean;
  readonly children: ReactNode;
}) {
  const context = useContext(VariablesContext);
  const targets = useContext(StyleTargets);
  if (!context || context.state.selected === null) {
    return children;
  }
  const index = context.state.selected;
  const { design, config } = context.state;
  const variant = design !== 'default';
  const overrides = design === 'dark' ? darkOverrides(config).layers : [];
  const members = targets ?? [{ layer: index }];
  const keysFor = (layer: number) => (design === 'mono' ? monoKeys(config, layer) : (overrides[layer] ?? []));
  const indirect = members.some(
    ({ layer }) =>
      (name.startsWith('svg.') && keysFor(layer).includes('src')) ||
      (name.startsWith('stop.') && keysFor(layer).includes('fill')),
  );
  const custom = members.some(({ layer, field }) => {
    const property = field === undefined ? name : 'svg.' + field;
    if (!variant) {
      return context.changed.get(layer)?.has(property);
    }
    const keys = keysFor(layer);
    return keys.includes(property) || (property === 'fill' && keys.some((key) => key.startsWith('stop.')));
  });
  const linked = variant && !custom && !indirect;
  return (
    <div className="group/property grid min-w-0 grid-cols-[minmax(0,1fr)_1.25rem] items-center gap-1.5">
      <div
        className={cn(
          'min-w-0',
          (compact || name.startsWith('stop.')) && 'only:col-span-full',
          linked && 'text-muted-foreground focus-within:text-foreground hover:text-foreground',
        )}
      >
        {children}
      </div>
      {!indirect && (custom || linked) && (
        <IconButton
          size="icon-xs"
          label={linked ? label + ' Inherits Default · Unlink' : (variant ? 'Inherit ' : 'Reset ') + label}
          className={
            custom
              ? 'text-link hover:bg-primary/10 hover:text-link'
              : 'text-muted-foreground [@media(hover:hover)]:opacity-0 group-hover/property:opacity-100 group-focus-within/property:opacity-100'
          }
          onClick={() =>
            dispatchStyle(context.dispatch, targets, {
              type: linked ? 'override-property' : variant ? 'inherit-property' : 'reset-property',
              scale,
              index,
              property: name,
            })
          }
        >
          {linked ? <Link2Icon aria-hidden="true" /> : <RotateCcwIcon aria-hidden="true" />}
        </IconButton>
      )}
    </div>
  );
}

export function NameInput(props: {
  readonly name: string;
  readonly label: string;
  readonly autoFocus?: boolean;
  readonly disabled?: boolean;
  readonly onSave: (name: string) => void;
  readonly onCancel?: () => void;
  readonly isTaken?: (name: string) => boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const canceled = useRef(false);
  const conflict = Boolean(draft && draft.trim() !== props.name && props.isTaken?.(draft.trim()));
  return (
    <Input
      aria-label={props.label}
      disabled={props.disabled}
      aria-invalid={conflict}
      title={conflict ? 'This name is already in use.' : undefined}
      value={draft ?? props.name}
      maxLength={100}
      ref={(input) => {
        if (input && props.autoFocus && draft === null && document.activeElement !== input) {
          input.focus();
          input.select();
        }
      }}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== 'Escape') {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Enter' && conflict) {
          event.currentTarget.setCustomValidity('This name is already in use.');
          event.currentTarget.reportValidity();
          event.currentTarget.setCustomValidity('');
          return;
        }
        canceled.current = event.key === 'Escape';
        event.currentTarget.blur();
      }}
      onBlur={() => {
        const name = draft?.trim();
        if (name && !conflict && !canceled.current && name !== props.name) {
          props.onSave(name);
        } else {
          props.onCancel?.();
        }
        canceled.current = false;
        setDraft(null);
      }}
    />
  );
}

export function VariablesSection({ state, dispatch }: VariableProps) {
  const variables = state.config.colorVariables ?? [];
  function add() {
    let number = variables.length + 1;
    while (variables.some((variable) => variable.name === `Color ${number}`)) {
      number++;
    }
    dispatch({ type: 'add-variable', name: `Color ${number}`, color: '#315BDB' });
  }
  return (
    <Section title="Variables" defaultOpen={variables.length > 0}>
      {variables.map((variable, index) => (
        <ColorField
          key={index}
          label={variable.name}
          value={variable.color}
          labelNode={
            <NameInput
              label={`Variable ${index + 1} Name`}
              name={variable.name}
              isTaken={(name) => variables.some((variable) => variable.name === name)}
              onSave={(name) => dispatch({ type: 'update-variable', index, name })}
            />
          }
          action={
            <IconButton label={`Delete ${variable.name}`} onClick={() => dispatch({ type: 'delete-variable', index })}>
              <Trash2Icon aria-hidden="true" />
            </IconButton>
          }
          onChange={(color) => dispatch({ type: 'update-variable', index, color })}
          onCommit={() => dispatch({ type: 'commit-history' })}
        />
      ))}
      <Button variant="outline" onClick={add}>
        <PlusIcon aria-hidden="true" /> Add Color Variable
      </Button>
    </Section>
  );
}

interface VariableColorProps {
  readonly compact?: boolean;
  readonly label: string;
  readonly value: string;
  readonly target: Omit<ColorBinding, 'design'>;
  readonly svg?: string;
}

export function VariableColor(props: VariableColorProps) {
  const color = useVariableColor(props);
  return color && <ColorField compact={props.compact} label={props.label} value={props.value} {...color} />;
}

export function useVariableColor(props: VariableColorProps) {
  const context = useContext(VariablesContext);
  const targets = useContext(StyleTargets);
  if (!context) {
    return null;
  }
  const { state, dispatch } = context;
  const design = state.design === 'dark' ? 'dark' : 'default';
  const target: ColorBinding = { ...props.target, design };
  const variables = state.config.colorVariables ?? [];
  const linked = variables.find((variable) => {
    if (!targets) {
      const inherited =
        design === 'dark' &&
        target.layer === undefined &&
        (state.config.dark?.overrides?.background === false ||
          (target.fallback && !state.config.dark?.fallback && !state.config.dark?.assets?.fallback));
      const fallback = target.fallback && backgroundAlpha(state.config.recipe.background) !== 'opaque';
      return variable.bindings.some((binding) =>
        sameBinding(binding, inherited ? { ...target, design: 'default', fallback } : target),
      );
    }
    return targets.every(({ layer, field }) =>
      variable.bindings.some((binding) => sameBinding(binding, { ...target, layer, index: field ?? target.index })),
    );
  });
  function change(color: string, variable?: number) {
    dispatchStyle(dispatch, targets, {
      type: 'set-color',
      target,
      color,
      variable,
      svg: props.svg,
    });
  }
  return {
    displayName: linked?.name ?? (colorAlpha(props.value) === 0 ? 'Transparent' : undefined),
    onChange: change,
    onCommit: () => dispatch({ type: 'commit-history' }),
    palette: variables.length > 0 && (
      <div className="grid min-w-0 gap-2 border-t pt-2">
        <div className="flex h-6 min-w-0 items-center justify-between gap-2 text-xs">
          <span className="shrink-0 font-medium">Variables</span>
          {linked && (
            <Button
              variant="ghost"
              size="xs"
              className="min-w-0 shrink text-muted-foreground"
              aria-label={'Detach ' + linked.name}
              title={'Detach ' + linked.name}
              onClick={() => change(props.value)}
            >
              <span className="truncate">{linked.name}</span>
              <UnlinkIcon aria-hidden="true" />
            </Button>
          )}
        </div>
        <div className="grid grid-cols-8 gap-2" role="group" aria-label={'Variables for ' + props.label}>
          {variables.map((variable, index) => (
            <Button
              key={index}
              size="icon-xs"
              variant="ghost"
              aria-label={'Link ' + props.label + ' to ' + variable.name}
              aria-pressed={linked === variable}
              title={variable.name + ' · ' + variable.color}
              className="aspect-square size-auto rounded-md border-black/10 hover:ring-2 hover:ring-ring/50 aria-pressed:ring-2 aria-pressed:ring-ring aria-pressed:ring-offset-1 aria-pressed:ring-offset-popover dark:border-white/15"
              disabled={target.fallback && colorAlpha(variable.color) < 1}
              onClick={() => change(variable.color, index)}
            >
              <span className={cn('block size-full rounded-[inherit]', Checkerboard)}>
                <span className="block size-full rounded-[inherit]" style={{ backgroundColor: variable.color }} />
              </span>
            </Button>
          ))}
        </div>
      </div>
    ),
  };
}
