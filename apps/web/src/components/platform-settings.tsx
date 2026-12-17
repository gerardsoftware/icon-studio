import { AllTargets, DefaultDirectories, isTargetEnabled } from '@icon-studio/core/browser';
import type { TargetName } from '@icon-studio/core/browser';
import { LocateFixedIcon, RotateCcwIcon } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import type { Dispatch } from 'react';

import {
  IconButton,
  Section,
  SliderCommitContext,
  SliderField,
  SelectField,
  SwitchField,
  fieldLabel,
} from '#components/controls';
import { CustomExports } from '#components/custom-exports';
import { VariantField } from '#components/export-style';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Switch } from '#components/ui/switch';
import { Assignments, variantAlpha } from '#engine/assignments';
import { normalizeOutputPath } from '#studio/output-path';
import type { OutputLocation } from '#studio/output-path';
import type { PwaManifest, StudioAction, StudioState, TargetPatch } from '#studio/state';

export const TargetLabels: Readonly<Record<TargetName, string>> = {
  web: 'Web',
  pwa: 'PWA',
  android: 'Android',
  ios: 'iOS',
  windows: 'Windows',
  macos: 'macOS',
};

interface PlatformProps {
  readonly state: StudioState;
  readonly dispatch: Dispatch<StudioAction>;
  readonly onError: (message: string) => void;
  readonly onEditVariant: (id: string) => void;
}

interface NavigationProps {
  readonly previews: ReadonlyArray<TargetName | 'custom'>;
  readonly onLocate: (target: TargetName | 'custom') => void;
}

function Locator({ target, previews, onLocate }: NavigationProps & { readonly target: TargetName | 'custom' }) {
  if (!previews.includes(target)) {
    return null;
  }
  return (
    <IconButton
      label={target === 'custom' ? 'Locate Custom Exports' : `Locate ${TargetLabels[target]} Previews`}
      onClick={() => onLocate(target)}
      className="mr-2 motion-safe:transition-opacity md:pointer-fine:opacity-0 group-hover/section:opacity-100 group-has-focus-visible/section:opacity-100"
    >
      <LocateFixedIcon aria-hidden="true" />
    </IconButton>
  );
}

export function PlatformSettings(props: PlatformProps & NavigationProps) {
  return (
    <SliderCommitContext value={() => props.dispatch({ type: 'commit-history' })}>
      <div className="border-b px-4 py-3">
        <OutputPath target="root" {...props} />
      </div>
      {AllTargets.map((target) => (
        <PlatformPanel key={target} target={target} {...props} />
      ))}
      <CustomExports {...props} locator={<Locator target="custom" {...props} />} />
    </SliderCommitContext>
  );
}

function PlatformPanel({
  target,
  previews,
  onLocate,
  ...props
}: PlatformProps & NavigationProps & { readonly target: TargetName }) {
  const { state, dispatch } = props;
  const { config } = state;
  const label = TargetLabels[target];
  return (
    <Section
      title={label}
      defaultOpen={false}
      action={
        <>
          <Locator target={target} previews={previews} onLocate={onLocate} />
          <Switch
            aria-label={`Enable ${label}`}
            checked={isTargetEnabled(config, target)}
            onCheckedChange={(enabled) => dispatch({ type: 'update-target', target, patch: { enabled } })}
          />
        </>
      }
    >
      <PlatformFields target={target} {...props} />
    </Section>
  );
}

function PlatformFields({ target, ...props }: PlatformProps & { readonly target: TargetName }) {
  const { state, dispatch } = props;
  const { config } = state;
  const label = TargetLabels[target];
  const own = config.targets?.[target];
  const update = (patch: TargetPatch) => dispatch({ type: 'update-target', target, patch });
  const primary = target === 'pwa' ? own?.standard : own?.variant;
  const canShape = target !== 'android' && target !== 'ios' && variantAlpha(config, primary) !== 'clear';
  return (
    <>
      {Assignments[target].map((assignment) => (
        <VariantField
          key={assignment.slot}
          config={config}
          assignment={assignment}
          value={own?.[assignment.slot]}
          onChange={(id) => update({ [assignment.slot]: id })}
          onEditVariant={props.onEditVariant}
        />
      ))}
      {target === 'macos' && own?.dark && (
        <p className="text-xs text-muted-foreground">Dark applies to the layered .icon file only.</p>
      )}
      {target === 'ios' && own?.dark && (
        <p className="text-xs text-muted-foreground">The Dark PNG uses the system background.</p>
      )}
      {canShape && (
        <SelectField
          label={target === 'pwa' ? 'Standard Shape' : target === 'macos' ? 'ICNS Shape' : 'Shape'}
          value={own?.enclosure === 'transparent' ? 'squircle' : (own?.enclosure ?? 'squircle')}
          options={[
            { value: 'squircle', label: 'Squircle' },
            { value: 'square', label: 'Square' },
            { value: 'circle', label: 'Circle' },
          ]}
          onChange={(enclosure) => {
            update({ enclosure });
            dispatch({ type: 'commit-history' });
          }}
        />
      )}
      <SliderField
        label="Scale"
        value={own?.foregroundScale ?? 1}
        min={0.1}
        max={2}
        step={0.01}
        unit="×"
        onChange={(foregroundScale) => update({ foregroundScale })}
      />
      <SliderField
        label="Padding"
        value={own?.padding ?? 0}
        min={0}
        max={45}
        unit="%"
        onChange={(padding) => update({ padding })}
      />
      <OutputPath target={target} {...props} />
      {target === 'pwa' && <ManifestSettings state={state} dispatch={dispatch} />}
      <Button
        variant="ghost"
        size="sm"
        disabled={!own && !config.output?.targets?.[target]}
        onClick={() => dispatch({ type: 'reset-target', target })}
      >
        <RotateCcwIcon aria-hidden="true" data-icon="inline-start" />
        Reset {label} Overrides
      </Button>
    </>
  );
}

function ManifestSettings({ state, dispatch }: Pick<PlatformProps, 'state' | 'dispatch'>) {
  const value = state.config.targets?.pwa?.manifest;
  const previous = useRef<PwaManifest>(true);
  const settings = typeof value === 'object' ? value : {};
  const name = state.config.recipe.name || 'App';
  const commit = () => dispatch({ type: 'commit-history' });
  const change = (manifest: PwaManifest) => dispatch({ type: 'update-target', target: 'pwa', patch: { manifest } });

  function update(key: string, text: string) {
    const next = { ...settings };
    if (text) {
      next[key] = text;
    } else {
      delete next[key];
    }
    change(Object.keys(next).length ? next : true);
  }

  function field(key: string, label: string, placeholder: string) {
    return (
      <label className="grid grid-cols-[6.25rem_minmax(0,1fr)] items-center gap-2.5">
        <span className={fieldLabel}>{label}</span>
        <Input
          placeholder={placeholder}
          value={typeof settings[key] === 'string' ? settings[key] : ''}
          autoComplete="off"
          onChange={(event) => update(key, event.currentTarget.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur();
            }
          }}
        />
      </label>
    );
  }

  return (
    <div className="grid gap-3 border-t pt-3">
      <SwitchField
        label="Generate Manifest"
        checked={!!value}
        onChange={(enabled) => {
          if (!enabled) {
            previous.current = value;
          }
          change(enabled ? (value === false ? previous.current : true) : false);
          commit();
        }}
      />
      {value && (
        <>
          {field('name', 'App Name', name)}
          {field('short_name', 'Short Name', typeof settings.name === 'string' ? settings.name : name)}
          {field('start_url', 'Start URL', '/')}
          <SelectField
            label="Display"
            value={typeof settings.display === 'string' ? settings.display : 'standalone'}
            options={[
              { value: 'standalone', label: 'Standalone' },
              { value: 'fullscreen', label: 'Fullscreen' },
              { value: 'minimal-ui', label: 'Minimal UI' },
              { value: 'browser', label: 'Browser' },
            ]}
            onChange={(display) => {
              update('display', display);
              commit();
            }}
          />
          <p className="text-xs text-muted-foreground">Saves manifest.webmanifest alongside the PWA icons.</p>
        </>
      )}
    </div>
  );
}

function OutputPath({ target, state, dispatch, onError }: PlatformProps & { readonly target: OutputLocation }) {
  const root = target === 'root';
  const label = root ? 'Output Root' : TargetLabels[target] + ' Output Path';
  const path = (root ? state.config.output?.dir : state.config.output?.targets?.[target]) ?? '';
  const pathHelp = root
    ? 'Enter a folder path for local builds.'
    : 'Use a relative folder such as public/icons or . for the output root.';
  const [draft, setDraft] = useState<string>();
  const canceled = useRef(false);
  const help = useId();
  const invalid = draft !== undefined && normalizeOutputPath(target, draft) === undefined;
  const save = (path: string) => dispatch({ type: 'set-output-path', target, path });

  return (
    <div className="grid gap-1.5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1">
        <label className="grid grid-cols-[6.25rem_minmax(0,1fr)] items-center gap-2.5">
          <span className={fieldLabel}>{root ? 'Output Root' : 'Output Path'}</span>
          <Input
            aria-label={label}
            aria-invalid={invalid}
            aria-describedby={invalid || root ? help : undefined}
            title={path || pathHelp}
            placeholder={root ? 'Recipe Directory' : DefaultDirectories[target]}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={draft ?? path}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' && event.key !== 'Enter') {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              if (event.key === 'Enter' && invalid) {
                return;
              }
              canceled.current = event.key === 'Escape';
              event.currentTarget.blur();
            }}
            onBlur={() => {
              if (draft !== undefined && !canceled.current) {
                if (invalid) {
                  onError(label + ' was unchanged. ' + pathHelp);
                } else {
                  save(draft);
                }
              }
              canceled.current = false;
              setDraft(undefined);
            }}
          />
        </label>
        <IconButton label={'Reset ' + label} disabled={!path} onClick={() => save('')}>
          <RotateCcwIcon aria-hidden="true" />
        </IconButton>
      </div>
      {invalid ? (
        <p role="alert" id={help} className="text-xs text-destructive">
          {pathHelp}
        </p>
      ) : root ? (
        <p id={help} className="text-xs text-muted-foreground">
          Relative to icon.json for CLI and API builds.
        </p>
      ) : null}
    </div>
  );
}
