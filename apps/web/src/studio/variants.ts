import type { IconConfigV1 } from '@icon-studio/core/browser';
import { getSlug } from '#studio/files';
import { availableKey } from '#studio/assets';
import { editColors, trackBindings } from '#studio/colors';
import { syncDark } from '#studio/dark';
import { syncMono } from '#studio/mono';
import type { EditAction, StudioState } from '#studio/state';

type Variant = NonNullable<IconConfigV1['variants']>[string];
type Preset = 'new' | 'dark' | 'transparent' | 'monochrome' | 'duplicate';
export type VariantAction =
  | { readonly type: 'select-variant'; readonly id: string }
  | { readonly type: 'add-variant'; readonly preset: Preset; readonly source?: string }
  | { readonly type: 'rename-variant'; readonly id: string; readonly name: string }
  | { readonly type: 'move-variant'; readonly id: string; readonly to: number }
  | { readonly type: 'delete-variant'; readonly id: string };

const Presets = { new: 'Variant', dark: 'Dark', transparent: 'Transparent', monochrome: 'Monochrome' } as const;

const Slots = ['variant', 'standard', 'maskable', 'appleTouch', 'dark', 'monochrome'] as const;
const Projects = new WeakMap<IconConfigV1, IconConfigV1>();

/** The active variant uses the existing property editors. Keep their working copy out of saves and dirty checks. */
export function projectConfig(config: IconConfigV1): IconConfigV1 {
  if (!config.variants || (!config.dark && !config.monoLayers)) {
    return config;
  }
  const saved = Projects.get(config);
  if (saved) {
    return saved;
  }
  const project = {
    ...config,
    dark: undefined,
    monoLayers: undefined,
    androidThemed: 'off' as const,
    colorVariables: config.colorVariables?.map((v) => ({
      ...v,
      bindings: v.bindings.filter((b) => b.design === 'default'),
    })),
  };
  Projects.set(config, project);
  return project;
}

export function inheritedDesign(config: IconConfigV1, transparent = false): NonNullable<IconConfigV1['dark']> {
  return {
    recipe: {
      ...config.recipe,
      appearance: 'default',
      background: transparent ? { colors: ['#00000000', '#00000000'] } : config.recipe.background,
    },
    fallback: transparent ? undefined : config.fallback,
    assets:
      !transparent && (config.assets?.background || config.assets?.fallback)
        ? { background: config.assets.background, fallback: config.assets.fallback }
        : undefined,
    overrides: { background: transparent, layers: config.recipe.layers?.map(() => []) ?? [] },
  };
}

function withVariant(config: IconConfigV1, variant: Variant): IconConfigV1 {
  if (variant.type === 'monochrome') {
    return { ...config, monoLayers: variant.monoLayers ?? [], androidThemed: 'logo' };
  }
  const colorVariables = config.colorVariables?.map((v) => {
    const extra = variant.bindings?.find((entry) => entry.name === v.name);
    return extra ? { ...v, bindings: [...v.bindings, ...extra.bindings] } : v;
  });
  return { ...config, dark: variant.design ?? inheritedDesign(config), colorVariables };
}

export function activateVariant(state: StudioState, id: string): StudioState {
  const config = projectConfig(state.config);
  const variant = config.variants && Object.hasOwn(config.variants, id) ? config.variants[id] : undefined;
  if (id !== 'default' && !variant) {
    return state;
  }
  const active = {
    ...state,
    config: variant ? withVariant(config, variant) : config,
    variantId: id,
    lastEdit: null,
  };
  if (!variant) {
    return { ...active, design: 'default' };
  }
  const mono = variant.type === 'monochrome';
  Projects.set(active.config, config);
  return { ...active, design: mono ? 'mono' : 'dark' };
}

// Remap in a single pass so swapping two IDs on import cannot redirect both to the same variant.
function remapReferences(config: IconConfigV1, changes: ReadonlyMap<string, string | undefined>): IconConfigV1 {
  const targets =
    config.targets &&
    Object.fromEntries(
      Object.entries(config.targets).map(([name, target]) => {
        const cleaned = { ...target };
        for (const key of Slots) {
          const id = cleaned[key];
          if (id && changes.has(id)) {
            const next = changes.get(id);
            if (next) {
              cleaned[key] = next;
            } else {
              delete cleaned[key];
            }
          }
        }
        return [name, cleaned];
      }),
    );
  const output = config.output && {
    ...config.output,
    exports: config.output.exports?.map((item) =>
      item.variant && changes.has(item.variant) ? { ...item, variant: changes.get(item.variant) } : item,
    ),
  };
  return { ...config, targets, output };
}

function variantStem(name: string) {
  const slug = getSlug(name, 'variant');
  // Integer object keys would jump to the front of the ordered variant list.
  return /^\d+$/.test(slug) ? 'variant-' + slug : slug;
}

/** Normalize older Studio projects on open. Reserve already matching keys before allocating collisions. */
export function normalizeVariantIds(config: IconConfigV1): IconConfigV1 {
  const entries = Object.entries(config.variants ?? {}).map(([id, variant]) => ({
    id,
    variant,
    stem: variantStem(variant.name),
  }));
  // Preserve collision suffixes even if the user reordered the variants before saving.
  const taken = new Set(['default']);
  for (const { id, stem } of entries) {
    if (id === stem || (id.startsWith(stem + '-') && /^(?:[2-9]|[1-9]\d+)$/.test(id.slice(stem.length + 1)))) {
      taken.add(id);
    }
  }
  const reserved = new Set(taken);
  const changes = new Map<string, string>();
  const variants = entries.map(({ id, variant, stem }) => {
    const next = reserved.has(id) ? id : availableKey(taken, stem);
    taken.add(next);
    if (id !== next) {
      changes.set(id, next);
    }
    return [next, variant] as const;
  });
  return changes.size ? remapReferences({ ...config, variants: Object.fromEntries(variants) }, changes) : config;
}

export function editVariants(state: StudioState, action: VariantAction) {
  const current = state.variantId ?? 'default';
  if (action.type === 'select-variant') {
    return action.id === current ? state : activateVariant(state, action.id);
  }
  let config = projectConfig(state.config);
  let variants = { ...config.variants };
  let groupVisibility = state.groupVisibility;
  let selected = current;
  if (action.type === 'add-variant') {
    const sourceId = action.source ?? current;
    const source = Object.hasOwn(variants, sourceId) ? variants[sourceId] : undefined;
    if (action.preset === 'duplicate' && sourceId !== 'default' && !source) {
      return state;
    }
    const base =
      action.preset === 'duplicate' ? (source?.name ?? 'Default').slice(0, 90) + ' Copy' : Presets[action.preset];
    const names = new Set(Object.values(variants).map((v) => v.name));
    let name = base;
    for (let number = 2; names.has(name); number++) {
      name = base + ' ' + number;
    }
    const id = availableKey(new Set(['default', ...Object.keys(variants)]), variantStem(name));
    const targets = config.targets;
    if (action.preset === 'monochrome') {
      variants[id] = { name, type: 'monochrome', monoLayers: [] };
      if (!targets?.android?.monochrome && !Object.values(config.variants ?? {}).some((v) => v.type === 'monochrome')) {
        config = { ...config, targets: { ...targets, android: { ...targets?.android, monochrome: id } } };
      }
    } else {
      variants[id] =
        action.preset === 'duplicate' && source
          ? { ...source, name }
          : { name, design: inheritedDesign(config, action.preset === 'transparent') };
      if (action.preset === 'dark' && id === 'dark' && !targets?.ios?.dark) {
        config = { ...config, targets: { ...targets, ios: { ...targets?.ios, dark: id } } };
      }
    }
    selected = id;
  } else {
    const { id } = action;
    const variant = variants[id];
    if (!Object.hasOwn(variants, id) || !variant || id === 'default') {
      return state;
    }
    if (action.type === 'rename-variant') {
      const name = action.name.trim();
      if (!name || name.length > 100 || name === 'Default' || Object.values(variants).some((v) => v.name === name)) {
        return state;
      }
      const taken = new Set(['default', ...Object.keys(variants)]);
      taken.delete(id);
      const next = availableKey(taken, variantStem(name));
      variants = Object.fromEntries(
        Object.entries(variants).map(([key, value]) => (key === id ? [next, { ...variant, name }] : [key, value])),
      );
      if (next !== id) {
        config = remapReferences(config, new Map([[id, next]]));
        if (selected === id) {
          selected = next;
        }
        if (groupVisibility?.[id]) {
          groupVisibility = { ...groupVisibility, [next]: groupVisibility[id] };
          delete groupVisibility[id];
        }
      }
    } else if (action.type === 'delete-variant') {
      delete variants[id];
      config = remapReferences(config, new Map([[id, undefined]]));
      if (groupVisibility) {
        groupVisibility = { ...groupVisibility };
        delete groupVisibility[id];
      }
      if (selected === id) {
        selected = 'default';
      }
    } else {
      const entries = Object.entries(variants);
      const from = entries.findIndex(([key]) => key === id);
      if (!Number.isInteger(action.to) || action.to === from || action.to < 0 || action.to >= entries.length) {
        return state;
      }
      entries.splice(from, 1);
      entries.splice(action.to, 0, [id, variant]);
      return activateVariant({ ...state, config: { ...config, variants: Object.fromEntries(entries) } }, selected);
    }
  }
  return activateVariant(
    { ...state, groupVisibility, config: { ...config, variants: Object.keys(variants).length ? variants : undefined } },
    selected,
  );
}

function storeVariant(variant: Variant, config: IconConfigV1): Variant {
  if (variant.type === 'monochrome') {
    return { ...variant, monoLayers: config.monoLayers ?? [] };
  }
  const bindings = config.colorVariables?.flatMap((v) => {
    const links = v.bindings.filter((b) => b.design === 'dark');
    return links.length ? [{ ...v, bindings: links }] : [];
  });
  return {
    ...variant,
    design: config.dark ?? inheritedDesign(config),
    bindings: bindings?.length ? bindings : undefined,
  };
}

/** Reuse the linked-property and index remapping rules for each inactive variant. */
export function syncVariants(before: StudioState, next: StudioState, action: EditAction): StudioState {
  const variants = before.config.variants;
  if (!variants || next === before || action.type === 'load-preset' || (action.type === 'import' && action.recipe)) {
    return next;
  }
  const variable =
    action.type === 'add-variable' || action.type === 'update-variable' || action.type === 'delete-variable';
  const shared = variable || next.config.recipe !== before.config.recipe || next.config.assets !== before.config.assets;
  const changed =
    next.config.dark !== before.config.dark ||
    next.config.monoLayers !== before.config.monoLayers ||
    next.config.colorVariables !== before.config.colorVariables;
  if (!shared && !changed) {
    return next;
  }
  const project = projectConfig(before.config);
  const result = { ...variants };
  for (const [id, variant] of Object.entries(variants)) {
    if (id === before.variantId) {
      result[id] = storeVariant(variant, next.config);
    } else if (shared && (variant.design || variant.monoLayers?.length)) {
      const previous = { ...before, design: 'default' as const, config: withVariant(project, variant) };
      if (variant.type === 'monochrome') {
        result[id] = storeVariant(
          variant,
          syncMono(
            previous,
            { ...next, config: { ...next.config, monoLayers: variant.monoLayers, androidThemed: 'logo' } },
            action,
          ).config,
        );
      } else {
        const projected = variable ? editColors(previous, action).config : previous.config;
        const following = {
          ...next,
          config: { ...next.config, dark: projected.dark, colorVariables: projected.colorVariables },
        };
        const tracked = trackBindings(previous, following, action);
        result[id] = storeVariant(variant, syncDark(previous, tracked, action, false).config);
      }
    }
  }
  return { ...next, config: { ...next.config, variants: result } };
}
