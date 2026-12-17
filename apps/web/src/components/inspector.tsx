// Layer editing in Studio.

import { BlendModes, canonicalJson, GlassEffectDefaults, listLayerEntries } from '@icon-studio/core/browser';
import type { BlendMode, GlassEffectKey, GlassSpec, ImageLayerSpec } from '@icon-studio/core/browser';
import {
  GroupIcon,
  UngroupIcon,
  ArrowLeftIcon,
  RotateCcwIcon,
  LockIcon,
  AlignHorizontalJustifyStartIcon,
  AlignHorizontalJustifyCenterIcon,
  AlignHorizontalJustifyEndIcon,
  AlignVerticalJustifyStartIcon,
  AlignVerticalJustifyCenterIcon,
  AlignVerticalJustifyEndIcon,
  MaximizeIcon,
} from 'lucide-react';
import { useContext, useState } from 'react';
import type { Dispatch } from 'react';

import {
  NumericField,
  IconButton,
  Section,
  SelectField,
  SliderCommitContext,
  SwitchField,
  fieldLabel,
} from '#components/controls';
import type { Option } from '#components/controls';
import { Button } from '#components/ui/button';
import { Collapsible, CollapsibleContent } from '#components/ui/collapsible';
import { canGroup, matchingGroup, rangeVisible, rangeIndices } from '#studio/groups';
import { Label } from '#components/ui/label';
import { ScrollArea } from '#components/ui/scroll-area';
import { NameInput, Property, VariablesContext, StyleTargets, dispatchStyle } from '#components/variables';
import { getLayers, isImageLayer, lookupFile, isLocked } from '#studio/state';
import { LayerFill } from '#components/layer-fill';
import type { SvgSource } from '#components/layer-fill';
import type { CanvasCommand } from '#studio/canvas-geometry';
import { darkOverrides } from '#studio/dark';
import { monoKeys } from '#studio/mono';
import type { StudioAction, StudioState, StyleTarget } from '#studio/state';
import type { RecipeCheck } from '#studio/validation';

type SpecularMode = 'off' | 'on' | 'inside' | 'outside';

const Transforms = [
  { key: 'x', label: 'X', min: -512, max: 512, unit: '%' },
  { key: 'y', label: 'Y', min: -512, max: 512, unit: '%' },
  { key: 'scale', label: 'Scale', min: 1, max: 400, unit: '%' },
  { key: 'rotation', label: 'Rotate', min: -360, max: 360, unit: '°' },
] as const;
const Alignments = [
  ['left', 'Align Left', AlignHorizontalJustifyStartIcon],
  ['center-x', 'Center Horizontally', AlignHorizontalJustifyCenterIcon],
  ['right', 'Align Right', AlignHorizontalJustifyEndIcon],
  ['top', 'Align Top', AlignVerticalJustifyStartIcon],
  ['center-y', 'Center Vertically', AlignVerticalJustifyCenterIcon],
  ['bottom', 'Align Bottom', AlignVerticalJustifyEndIcon],
  ['fit', 'Fit to Canvas', MaximizeIcon],
] as const;

function Alignment({ dispatch }: { readonly dispatch: Dispatch<StudioAction | CanvasCommand> }) {
  return (
    <div role="group" aria-label="Align" className="flex items-center justify-between gap-1 rounded-lg border p-0.5">
      {Alignments.map(([alignment, label, Icon]) => (
        <IconButton
          key={alignment}
          label={label}
          className="h-7 min-w-0 flex-1 rounded-md"
          onClick={() => dispatch({ type: 'align', alignment })}
        >
          <Icon aria-hidden="true" />
        </IconButton>
      ))}
    </div>
  );
}

/** A selection rotates relative to its current arrangement. Only commit the final delta. */
function SelectionRotation({ dispatch }: { readonly dispatch: Dispatch<StudioAction | CanvasCommand> }) {
  const [draft, setDraft] = useState(0);
  return (
    <NumericField
      label="Rotate By"
      value={draft}
      min={-360}
      max={360}
      unit="°"
      onChange={setDraft}
      onCommit={(degrees) => {
        if (degrees) {
          dispatch({ type: 'rotate-selection', degrees });
        }
        setDraft(0);
      }}
    />
  );
}

function ResetOverrides() {
  const context = useContext(VariablesContext);
  if (!context || context.state.design === 'default') {
    return null;
  }
  const { config, design } = context.state;
  const dark = darkOverrides(config);
  const changed =
    design === 'dark'
      ? dark.background || dark.layers.some((row) => row.length > 0)
      : config.recipe.layers?.some((_, index) => monoKeys(config, index).length);
  if (!changed) {
    return null;
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      className="ml-auto text-link"
      aria-label="Reset All Overrides"
      title="Reset All Variant Overrides"
      onClick={() => context.dispatch({ type: 'reset-variant' })}
    >
      <RotateCcwIcon className="size-3" aria-hidden="true" />
      Reset All
    </Button>
  );
}

const SpecularOptions: ReadonlyArray<Option<SpecularMode>> = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On' },
  { value: 'inside', label: 'Inside' },
  { value: 'outside', label: 'Outside' },
];

const BlendOptions: ReadonlyArray<Option<BlendMode>> = BlendModes.map((mode) => ({
  value: mode,
  label: toLabel(mode),
}));

/** The advanced glass effects the inspector exposes, with slider ranges that suit each one. */
const AdvancedEffects: ReadonlyArray<{
  readonly key: GlassEffectKey;
  readonly label: string;
  readonly max: number;
  readonly step: number;
}> = [
  { key: 'bevel', label: 'Bevel', max: 5, step: 0.05 },
  { key: 'frostiness', label: 'Frostiness', max: 100, step: 1 },
  { key: 'keyHighlight', label: 'Key Light', max: 200, step: 1 },
  { key: 'fillHighlight', label: 'Fill Light', max: 200, step: 1 },
  { key: 'darklight', label: 'Edge Definition', max: 200, step: 1 },
];

const LayerDefaults = { svgScale: 80, rasterScale: 100, translucency: 50, blur: 50, shadow: 50 } as const;
export function Inspector(props: {
  readonly state: StudioState;
  readonly check: RecipeCheck | null;
  readonly dispatch: Dispatch<StudioAction | CanvasCommand>;
  readonly standalone: boolean;
  readonly onBack: () => void;
}) {
  return (
    <SliderCommitContext value={() => props.dispatch({ type: 'commit-history' })}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-2 border-b px-4">
          <IconButton className="sm:hidden" label="Back to Design" onClick={props.onBack}>
            <ArrowLeftIcon aria-hidden="true" />
          </IconButton>
          <h2 className="text-sm font-semibold">
            {props.state.range
              ? matchingGroup(props.state.config, props.state.range)
                ? 'Group Properties'
                : 'Selection'
              : 'Layer Properties'}
          </h2>
          {!props.standalone && <ResetOverrides />}
        </div>
        {props.standalone || props.state.selected === null ? (
          <p className="grid flex-1 place-items-center px-4 text-center text-sm text-muted-foreground">
            {props.standalone ? 'Mono uses an imported SVG.' : 'Select a layer'}
          </p>
        ) : (
          <ScrollArea className="min-h-0 flex-1">
            <LayerInspector {...props} />
          </ScrollArea>
        )}
      </div>
    </SliderCommitContext>
  );
}

function LayerInspector(props: {
  readonly state: StudioState;
  readonly check: RecipeCheck | null;
  readonly dispatch: Dispatch<StudioAction | CanvasCommand>;
}) {
  const { state, check, dispatch } = props;
  const index = state.selected;
  const layer = index === null ? undefined : getLayers(state)[index];
  if (index === null || !layer) {
    return null;
  }
  const resolved = check?.ok ? check.resolved : undefined;
  const design = state.design === 'dark' ? (resolved?.variants?.[state.variantId ?? 'default'] ?? resolved) : resolved;
  function svgSource(item: ImageLayerSpec, position: number): Array<SvgSource> {
    const asset = design?.layerAssets[`layers.${position}`];
    const file = item.src && lookupFile(state.files, item.src);
    const svg = item.src?.trimStart().startsWith('<')
      ? item.src
      : typeof file === 'string'
        ? file
        : item.src?.startsWith('data:image/svg') && asset?.kind === 'svg'
          ? asset.svg.content
          : undefined;
    return svg ? [{ layer: position, svg }] : [];
  }
  const range = state.range;
  const locks = (range ? rangeIndices(range) : [index]).filter((i) => isLocked(state, i));
  if (locks.length) {
    return (
      <div className="grid justify-items-center gap-3 px-4 py-8 text-center">
        <LockIcon className="size-5 text-muted-foreground" aria-hidden="true" />
        <p className="text-sm">{range ? 'This selection includes locked layers.' : 'This layer is locked.'}</p>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            dispatch({
              type: 'toggle-lock',
              index: locks[0] ?? index,
              range: { start: locks[0] ?? index, count: locks.length, indices: locks },
            })
          }
        >
          Unlock {locks.length === 1 ? 'Layer' : 'Layers'}
        </Button>
      </div>
    );
  }
  if (range) {
    const group = matchingGroup(state.config, range);
    const layers = getLayers(state);
    const positions = rangeIndices(range);
    const members = positions.map((i) => layers[i]).filter(isImageLayer);
    const targets = positions.map((position) => ({ layer: position }));
    const sources = positions.flatMap((position) => {
      const member = layers[position];
      return isImageLayer(member) ? svgSource(member, position) : [];
    });
    const fill = isImageLayer(layer) && canonicalJson(layer.fill ?? {});
    const glass = isImageLayer(layer) && canonicalJson(layer.liquidGlass ?? {});
    return (
      <>
        <div className="flex flex-col gap-2 px-4 py-3">
          {group && (
            <Label className="grid grid-cols-[6.25rem_minmax(0,1fr)] items-center gap-2.5">
              <span className={fieldLabel}>Name</span>
              <NameInput
                label="Group Name"
                disabled={state.design !== 'default'}
                name={group.name}
                isTaken={(value) => state.config.layerGroups?.some((item) => item.name === value) ?? false}
                onSave={(name) => dispatch({ type: 'rename-group', start: range.start, count: range.count, name })}
              />
            </Label>
          )}
          <SwitchField
            label="Visible"
            checked={rangeVisible(state.config, range)}
            onChange={() => dispatch({ type: 'edit-range', range, command: 'visibility' })}
          />
          {members.length === positions.length && (
            <>
              <Alignment dispatch={dispatch} />
              <SelectionRotation dispatch={dispatch} />
            </>
          )}
          {(group || canGroup(state.config, range)) && (
            <Button
              variant="outline"
              onClick={() => dispatch({ type: 'edit-range', range, command: group ? 'ungroup' : 'group' })}
            >
              {group ? <UngroupIcon aria-hidden="true" /> : <GroupIcon aria-hidden="true" />}
              {group ? 'Ungroup' : `Group ${range.count} Layers`}
            </Button>
          )}
        </div>
        {members.length === positions.length && state.design !== 'mono' && isImageLayer(layer) && (
          <Appearance
            key={group?.id ?? positions.join(',')}
            layer={layer}
            index={index}
            dispatch={dispatch}
            sources={sources}
            targets={targets}
            mixedFill={members.some((item) => canonicalJson(item.fill ?? {}) !== fill)}
            mixedGlass={members.some((item) => canonicalJson(item.liquidGlass ?? {}) !== glass)}
          />
        )}
      </>
    );
  }
  if (!isImageLayer(layer)) {
    if (state.design === 'mono') {
      return (
        <div className="p-4">
          <Property label="Visibility" name="visible">
            <SwitchField
              label="Visible"
              checked={layer.visible !== false}
              onChange={() => dispatch({ type: 'toggle-layer-visibility', index })}
            />
          </Property>
        </div>
      );
    }
    return (
      <p className="p-4 text-muted-foreground">
        <span className="font-medium text-foreground">{layer.name ?? 'Group'}</span> is a group. Edit its children in
        icon.json; here you can show, hide, reorder or delete it.
      </p>
    );
  }
  const defaultScale = design?.layerAssets[`layers.${index}`]?.defaultScale;
  const svg = svgSource(layer, index)[0]?.svg;
  return (
    <ImageLayerInspector
      key={index}
      design={state.design}
      svg={svg}
      isTaken={(name) => listLayerEntries(state.config.recipe).some((entry) => entry.layer.name?.trim() === name)}
      index={index}
      layer={layer}
      defaultScale={defaultScale}
      dispatch={dispatch}
    />
  );
}

function ImageLayerInspector(props: {
  readonly design: StudioState['design'];
  readonly isTaken: (name: string) => boolean;
  readonly svg: string | undefined;
  readonly index: number;
  readonly layer: ImageLayerSpec;
  readonly defaultScale: number | undefined;
  readonly dispatch: Dispatch<StudioAction | CanvasCommand>;
}) {
  const { index, layer, defaultScale, dispatch } = props;
  const isSvg =
    props.svg !== undefined ||
    layer.src === undefined ||
    layer.src.toLowerCase().endsWith('.svg') ||
    layer.src.startsWith('data:image/svg');
  const layout = {
    scale: layer.layout?.scale ?? defaultScale ?? (isSvg ? LayerDefaults.svgScale : LayerDefaults.rasterScale),
    x: layer.layout?.x ?? 0,
    y: layer.layout?.y ?? 0,
    rotation: layer.layout?.rotation ?? 0,
  };
  return (
    <>
      <div className="flex flex-col gap-2 px-4 py-3">
        <Label className="grid grid-cols-[6.25rem_minmax(0,1fr)] items-center gap-2.5">
          <span className={fieldLabel}>Name</span>
          <NameInput
            label="Layer Name"
            disabled={props.design !== 'default'}
            isTaken={props.isTaken}
            name={layer.name ?? ''}
            onSave={(name) => dispatch({ type: 'rename-layer', index, name })}
          />
        </Label>
        <Property label="Visibility" name="visible">
          <SwitchField
            label="Visible"
            checked={layer.visible !== false}
            onChange={() => dispatch({ type: 'toggle-layer-visibility', index })}
          />
        </Property>
      </div>
      <div className="grid gap-2.5 border-t px-4 py-3">
        <h3 className="text-sm font-semibold">Position</h3>
        <Alignment dispatch={dispatch} />
        <div className="grid grid-cols-2 gap-x-1 gap-y-2">
          {Transforms.map(({ key, label, min, max, unit }) => (
            <Property key={key} name={`layout.${key}`} label={label} scale={layout.scale}>
              <NumericField
                compact
                label={label}
                value={layout[key]}
                min={min}
                max={max}
                unit={unit}
                onChange={(value) => {
                  if (key === 'rotation') {
                    dispatch({ type: 'rotate-selection', degrees: value, absolute: true });
                  } else {
                    dispatch({ type: 'update-layout', index, layout: { [key]: value } });
                  }
                }}
              />
            </Property>
          ))}
        </div>
      </div>
      {props.design !== 'mono' && (
        <div className="grid gap-2.5 border-t px-4 py-3">
          <h3 className="text-sm font-semibold">Appearance</h3>
          <div className="grid grid-cols-2 gap-x-1">
            <Property name="blendMode" label="Blend">
              <SelectField
                hideLabel
                label="Blend"
                value={layer.blendMode ?? 'normal'}
                options={BlendOptions}
                onChange={(blendMode) => dispatch({ type: 'update-layer', index, patch: { blendMode } })}
              />
            </Property>
            <Property name="opacity" label="Opacity">
              <NumericField
                compact
                label="Opacity"
                value={layer.opacity ?? 100}
                min={0}
                max={100}
                unit="%"
                onChange={(opacity) => dispatch({ type: 'update-layer', index, patch: { opacity } })}
              />
            </Property>
          </div>
        </div>
      )}
      {props.design !== 'mono' && (
        <Appearance
          layer={layer}
          index={index}
          dispatch={dispatch}
          sources={props.svg ? [{ layer: index, svg: props.svg }] : []}
        />
      )}
    </>
  );
}

function Appearance({
  layer,
  index,
  dispatch,
  sources,
  targets,
  mixedFill,
  mixedGlass,
}: {
  readonly layer: ImageLayerSpec;
  readonly index: number;
  readonly dispatch: Dispatch<StudioAction>;
  readonly sources: ReadonlyArray<SvgSource>;
  readonly targets?: ReadonlyArray<StyleTarget>;
  readonly mixedFill?: boolean;
  readonly mixedGlass?: boolean;
}) {
  return (
    <StyleTargets value={targets}>
      <LayerFill
        sources={sources}
        dispatch={dispatch}
        index={index}
        hasSource={Boolean(layer.src)}
        fill={mixedFill ? undefined : layer.fill}
        mixed={mixedFill}
        onChange={(fill) => dispatchStyle(dispatch, targets, { type: 'update-layer', index, patch: { fill } })}
      />
      <GlassSection
        glass={layer.liquidGlass}
        mixed={mixedGlass}
        onChange={(glass) => dispatchStyle(dispatch, targets, { type: 'update-glass', index, glass })}
        onEffect={(key, value) => dispatchStyle(dispatch, targets, { type: 'set-glass-effect', index, key, value })}
        onResetEffects={() => dispatchStyle(dispatch, targets, { type: 'reset-glass-effects', index })}
      />
    </StyleTargets>
  );
}

function GlassSection(props: {
  readonly mixed?: boolean | undefined;
  readonly glass: GlassSpec | undefined;
  readonly onChange: (glass: Partial<GlassSpec>) => void;
  readonly onEffect: (key: GlassEffectKey, value: number) => void;
  readonly onResetEffects: () => void;
}) {
  const { glass, onChange } = props;
  const isEnabled = glass?.enabled ?? true;
  const specular = glass?.specular ?? true;
  const specularMode: SpecularMode = specular === true ? 'on' : specular === false ? 'off' : specular;
  const blur = { enabled: glass?.blur?.enabled ?? false, value: glass?.blur?.value ?? LayerDefaults.blur };
  const translucency = {
    enabled: glass?.translucency?.enabled ?? true,
    value: glass?.translucency?.value ?? LayerDefaults.translucency,
  };
  const shadow = { enabled: glass?.shadow?.enabled ?? true, value: glass?.shadow?.value ?? LayerDefaults.shadow };
  const effects = { ...GlassEffectDefaults, ...glass?.effects };
  const hasCustomEffects = Object.values(glass?.effects ?? {}).some((value) => value !== undefined);

  return (
    <Collapsible open={isEnabled} className="[--panel-duration:160ms]">
      <div className="flex flex-col gap-2.5 border-t px-4 py-3">
        <Property name="liquidGlass.enabled" label="Liquid Glass">
          <SwitchField heading label="Liquid Glass" checked={isEnabled} onChange={(enabled) => onChange({ enabled })} />
        </Property>
        {props.mixed && (
          <p className="text-xs text-muted-foreground">
            Mixed settings. Controls show the first layer. Changes apply to all layers.
          </p>
        )}
      </div>
      <CollapsibleContent inert={!isEnabled}>
        <div className="flex flex-col gap-2.5 px-4 pb-3">
          <Property name="liquidGlass.specular" label="Specular">
            <SelectField
              label="Specular"
              value={specularMode}
              options={SpecularOptions}
              onChange={(mode) => onChange({ specular: mode === 'on' ? true : mode === 'off' ? false : mode })}
            />
          </Property>
          <Property name="liquidGlass.specularIntensity" label="Highlight">
            <NumericField
              slider
              label="Highlight"
              value={glass?.specularIntensity ?? 100}
              min={0}
              max={100}
              unit="%"
              disabled={specularMode === 'off'}
              onChange={(specularIntensity) => onChange({ specularIntensity })}
            />
          </Property>
          <Property name="liquidGlass.refraction" label="Refraction">
            <SwitchField
              label="Refraction"
              checked={glass?.refraction?.enabled ?? false}
              onChange={(enabled) => onChange({ refraction: { enabled } })}
            />
          </Property>
          <ToggleSlider label="Blur" toggle={blur} max={100} onChange={(next) => onChange({ blur: next })} />
          <ToggleSlider
            label="Translucency"
            toggle={translucency}
            max={100}
            onChange={(next) => onChange({ translucency: next })}
          />
          <ToggleSlider label="Shadow" toggle={shadow} max={200} onChange={(next) => onChange({ shadow: next })} />
          <Property name="liquidGlass.aberration" label="Aberration">
            <NumericField
              slider
              label="Aberration"
              value={glass?.aberration ?? 0}
              min={0}
              max={100}
              unit="%"
              disabled={glass?.refraction?.enabled !== true}
              onChange={(aberration) => onChange({ aberration })}
            />
          </Property>
        </div>
        <Section
          title="Advanced Effects"
          defaultOpen={false}
          action={
            hasCustomEffects && (
              <IconButton label="Reset Effects" onClick={props.onResetEffects}>
                <RotateCcwIcon aria-hidden="true" className="size-3" />
              </IconButton>
            )
          }
        >
          {AdvancedEffects.map((effect) => (
            <Property key={effect.key} name={`liquidGlass.effects.${effect.key}`} label={effect.label}>
              <NumericField
                slider
                label={effect.label}
                value={effects[effect.key]}
                min={0}
                max={effect.max}
                step={effect.step}
                disabled={
                  (effect.key === 'bevel' && glass?.refraction?.enabled !== true) ||
                  (effect.key === 'frostiness' && !blur.enabled) ||
                  ((effect.key === 'keyHighlight' || effect.key === 'fillHighlight' || effect.key === 'darklight') &&
                    specularMode === 'off')
                }
                onChange={(value) => props.onEffect(effect.key, value)}
              />
            </Property>
          ))}
        </Section>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ToggleSlider(props: {
  readonly label: string;
  readonly toggle: { readonly enabled: boolean; readonly value: number };
  readonly max: number;
  readonly disabled?: boolean;
  readonly onChange: (toggle: { readonly enabled?: boolean; readonly value?: number }) => void;
}) {
  const { toggle } = props;
  const prefix = 'liquidGlass.' + props.label.toLowerCase();
  return (
    <Collapsible open={toggle.enabled}>
      <Property name={prefix + '.enabled'} label={props.label}>
        <SwitchField
          label={props.label}
          checked={toggle.enabled}
          disabled={props.disabled === true}
          onChange={(enabled) => props.onChange({ enabled })}
        />
      </Property>
      <CollapsibleContent inert={!toggle.enabled}>
        <div className="pt-1">
          <Property name={prefix + '.value'} label={props.label + ' Amount'}>
            <NumericField
              slider
              label="Amount"
              ariaLabel={props.label + ' Amount'}
              value={toggle.value}
              min={0}
              max={props.max}
              unit="%"
              disabled={props.disabled === true}
              onChange={(value) => props.onChange({ value })}
            />
          </Property>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function toLabel(value: string) {
  const spaced = value.replaceAll('-', ' ');
  return spaced.replaceAll(/\b[a-z]/g, (letter) => letter.toUpperCase());
}
