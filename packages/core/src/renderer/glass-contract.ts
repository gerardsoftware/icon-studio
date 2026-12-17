// Ported from Liquid Composer 2.1.0 (`src/engine/glassContract.ts`), MIT License, Copyright (c) 2026 Eddu
// (see THIRD_PARTY_NOTICES.md). The tables are Icon Composer 27.2 calibration values, in units of 1/1024 of size.

import { GlassEffectDefaults } from '#recipe/schema';
import type { GlassSpec } from '#recipe/schema';

const GlassDefaults = { translucency: 50, blur: 50, shadow: 50 } as const;

interface GlassToggle {
  readonly enabled: boolean;
  readonly value: number;
}

/** A layer's glass settings with Liquid Composer's defaults applied. */
export interface GlassState {
  readonly enabled: boolean;
  readonly specular: boolean | 'inside' | 'outside';
  readonly specularIntensity: number;
  readonly refractionEnabled: boolean;
  readonly blur: GlassToggle;
  readonly translucency: GlassToggle;
  readonly shadow: GlassToggle;
  readonly aberration: number;
  readonly effects: { readonly [Key in keyof typeof GlassEffectDefaults]: number };
}

/** Liquid Composer's `mergeGlass` over `defaultLiquidGlass()`. */
export function resolveGlass(spec: GlassSpec | undefined): GlassState {
  return {
    enabled: spec?.enabled ?? true,
    specular: spec?.specular ?? true,
    specularIntensity: spec?.specularIntensity ?? 100,
    refractionEnabled: spec?.refraction?.enabled ?? false,
    blur: { enabled: spec?.blur?.enabled ?? false, value: spec?.blur?.value ?? GlassDefaults.blur },
    translucency: {
      enabled: spec?.translucency?.enabled ?? true,
      value: spec?.translucency?.value ?? GlassDefaults.translucency,
    },
    shadow: { enabled: spec?.shadow?.enabled ?? true, value: spec?.shadow?.value ?? GlassDefaults.shadow },
    aberration: spec?.aberration ?? 0,
    effects: { ...GlassEffectDefaults, ...spec?.effects },
  };
}

export interface GlyphHighlight {
  readonly distance: number;
  readonly minPx: number;
  readonly spreadDeg: number;
  readonly bias: number;
  readonly curvature: number;
  /** Radians from the key light. */
  readonly angleFromKey: number;
  readonly opacity: number;
  readonly outsetOpacity?: number;
  readonly dark: boolean;
}

/** Highlights on the edge of every glass layer: 0 to 3 are lights, 4 and 5 are darklights. */
export const GlyphHighlights: ReadonlyArray<GlyphHighlight> = [
  { distance: 4, minPx: 1, spreadDeg: 90, bias: 0.5, curvature: 0.75, angleFromKey: 0, opacity: 1, dark: false },
  { distance: 16, minPx: 4, spreadDeg: 60, bias: 0.08, curvature: 1, angleFromKey: 0, opacity: 1, dark: false },
  { distance: 4, minPx: 1, spreadDeg: 60, bias: 0.5, curvature: 0.75, angleFromKey: Math.PI, opacity: 1, dark: false },
  { distance: 16, minPx: 4, spreadDeg: 60, bias: 0.08, curvature: 1, angleFromKey: Math.PI, opacity: 1, dark: false },
  {
    distance: 4,
    minPx: 1,
    spreadDeg: 90,
    bias: 0.2,
    curvature: 0.75,
    angleFromKey: Math.PI / 2,
    opacity: 1,
    outsetOpacity: 0.9,
    dark: true,
  },
  {
    distance: 4,
    minPx: 1,
    spreadDeg: 90,
    bias: 0.2,
    curvature: 0.75,
    angleFromKey: -Math.PI / 2,
    opacity: 1,
    outsetOpacity: 0.9,
    dark: true,
  },
];

export interface ChicletHighlight {
  readonly distance: number;
  readonly spreadDeg: number;
  readonly bias: number;
  readonly angleFromKey: number;
  readonly opacity: number;
  readonly dark: boolean;
}

/** Radians, 0 = top. */
export const ChicletLightLongitude = 0;

/** Highlights on the edge of the squircle plate in the color appearances. */
export const ChicletHighlights: ReadonlyArray<ChicletHighlight> = [
  { distance: 10, spreadDeg: 120, bias: 0.5, angleFromKey: 0, opacity: 0.2, dark: false },
  { distance: 40, spreadDeg: 90, bias: 0.08, angleFromKey: 0, opacity: 0.5, dark: false },
  { distance: 10, spreadDeg: 120, bias: 0.5, angleFromKey: Math.PI, opacity: 0.2, dark: false },
  { distance: 40, spreadDeg: 90, bias: 0.08, angleFromKey: Math.PI, opacity: 0.25, dark: false },
  { distance: 10, spreadDeg: 60, bias: 0.5, angleFromKey: Math.PI / 2, opacity: 0.2, dark: true },
  { distance: 10, spreadDeg: 60, bias: 0.5, angleFromKey: -Math.PI / 2, opacity: 0.2, dark: true },
];

/** Highlights on the edge of the squircle plate in the Clear appearances, written to the Clear mask. */
export const ChicletClearHighlights: ReadonlyArray<ChicletHighlight> = [
  { distance: 10, spreadDeg: 100, bias: 0.5, angleFromKey: 0, opacity: 1.25, dark: false },
  { distance: 44, spreadDeg: 45, bias: 0.5, angleFromKey: 0, opacity: 0.5, dark: false },
  { distance: 9, spreadDeg: 65, bias: 0.5, angleFromKey: Math.PI / 2, opacity: 0.25, dark: true },
  { distance: 9, spreadDeg: 65, bias: 0.5, angleFromKey: -Math.PI / 2, opacity: 0.25, dark: true },
];

/** Rec. 709 luma of the brightest plate corner at which the plate counts as bright. */
export const ChicletMinBrightLuma = 0.99;

/** A vibrant color matrix: `black + (white − black)·Y + sat·(c − Y)`. */
export interface Vcm {
  readonly black: number;
  readonly white: number;
  readonly sat: number;
}

export const HighlightVcm: Vcm = { black: 0.2, white: 1.2, sat: 1.25 };
export const DarklightVcm: Vcm = { black: -0.15, white: 0.7, sat: 1.25 };

export const ClearMode = {
  contentLightening: 0.85,
  lightening: 1,
  darkening: 0.3,
  highlights: 1,
  lighteningVcm: { black: 0.9, white: 2.5, sat: 2 },
  highlightsVcm: { black: 0.2, white: 1.35, sat: 1.4 },
} as const;

/** Linear gray of the flat Clear plate. */
export const MitigatedChiclet = { clearLight: 0.5, clearDark: 0.17 } as const;

export const Material = { blurMax: 64, heightMin: 12.8, heightRange: 243.2, strengthMax: 640 } as const;

export const LayerShadow = {
  offsetY: 32,
  ringWidth: 16,
  radius: 0.3,
  neutralOpacity: 0.375,
  maxOverdraw: 0.2,
  translucencyForMaxOverdraw: 0.3,
} as const;

export const SystemDarkGradient = ['#1F1F1F', '#0F0F0F'] as const;

/** Corner radius of the squircle plate, as a fraction of the icon size. */
export const ChicletCornerRadius = 0.26;

export type DarklightPlacement = 'off' | 'inside' | 'outside';

/** Everything the glass shader needs for one layer. Sizes are render pixels unless noted. */
export interface LiquidGlassParams {
  /** True only for the `dark` appearance. */
  readonly darkMode: boolean;
  /** The sampled backdrop can contain transparent pixels between foreground layers. */
  readonly transparent?: boolean;
  /** Alpha of a solid or gradient paint, separate from the shape and the layer opacity. */
  readonly paintAlpha?: number | Float32Array | undefined;
  /** Background blur radius; 0 turns the blur off. */
  readonly blurRadiusPx: number;
  /** 0 to 1. */
  readonly frostiness: number;
  /** T, 0 to 1. */
  readonly translucency: number;
  /** x0, y0, width, height as fractions of the icon, y down. */
  readonly layerBounds: readonly [number, number, number, number];
  /** Signed; 0 turns refraction off. */
  readonly refractionStrengthPx: number;
  readonly refractionHeightPx: number;
  /** 0 to 1. */
  readonly aberration: number;
  /** Degrees, 0 = right, counterclockwise. */
  readonly lightAngle: number;
  readonly placement: DarklightPlacement;
  /** 0 to 1. */
  readonly lightIntensity: number;
  readonly keyGain: number;
  readonly fillGain: number;
  readonly darkGain: number;
  /** The layer's own shadow over the glass background; 0 = none. */
  readonly shadowAlpha: number;
  /** The layer's own shadow over its content, before the highlights. */
  readonly overdrawAlpha: number;
  /** Writes the Clear mask (R = clearMask × luma, G = 1, B = 0) instead of color when set. */
  readonly clearMask?: number;
}
