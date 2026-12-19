// The Liquid Glass pass for one layer. Ported from Liquid Composer 2.1.0 (`src/engine/LiquidGlass.ts`
// and `shaders/liquidGlass.frag.glsl` with SDF_FIELD), MIT License, Copyright (c) 2026 Eddu
// (see THIRD_PARTY_NOTICES.md). The field, blur grid and render target are cropped to active bounds.

import type {
  Canvas,
  CanvasKit,
  Image,
  MallocObj,
  Paint,
  RuntimeEffect,
  Shader,
  TypedArray,
} from '@open-pencil/canvaskit';

import { getSkia } from '#renderer/skia';
import {
  buildBlurSourceShader,
  buildGlassGeneralShader,
  buildGlassInteriorShader,
  getBlurShaderKey,
  getGlassGeneralKey,
  getGlassInteriorKey,
} from './liquid-glass-shader.ts';
import type {
  BlurShaderVariant,
  GlassGeneralVariant,
  GlassInteriorVariant,
  ShadowMode,
} from './liquid-glass-shader.ts';
import { GlyphHighlights, Material } from './glass-contract.ts';
import type { LiquidGlassParams } from './glass-contract.ts';
import { blurPlanes, buildSdfFieldRect, createSurface } from './pixel-buffer.ts';
import type { PixelRect, SdfField, Surface } from './pixel-buffer.ts';

/** Highlight reach and margin around the layer frame, in 1/1024 of the icon. */
const SdfReach = 20;
/** Sigma of the blur that smooths the SDF seed mask, as a fraction of the icon size. */
const SdfSmoothing = 0.005;
const SdfSmoothingMax = 4.95;
/** Depth at which refraction saturates, as a fraction of the icon size. */
const RefractionSaturation = 0.2;
const HighlightStride = 8;
const FirstDarklight = 4;
const Epsilon = 0.0001;
const MinBiasDenom = 1 / 1024;
const TileSize = 8;
const FullCropRatio = 0.6;
const MaxCachedEffects = 64;
const MaxRetainedScratchFloats = 2 * 1024 * 1024;
const MinSdfPad = 7;
const FloatAbsMask = 0x7f_ff_ff_ff;

/** Above this blur sigma, a half-resolution Gaussian pass is Nyquist-bandlimited and 4× faster. */
const HalfResBlurMinSigma = 6;
const HalfResBlurMinEdge = 64;

interface CachedLayerField {
  readonly key: string;
  readonly field: SdfField;
  readonly coverage: Float32Array;
}

// Material sliders reuse the silhouette field while the placed layer and search bounds stay fixed.
const LayerFields = new WeakMap<Surface, CachedLayerField>();
// Only detached artwork can give up its field. A live layer may still reuse
// its normals when a material slider changes.
let detachedField: WeakRef<CachedLayerField> | undefined;
export function releaseLayerField(layer: Surface) {
  const entry = LayerFields.get(layer);
  if (entry) {
    LayerFields.delete(layer);
    detachedField = new WeakRef(entry);
  }
}

const EffectCache = new WeakMap<CanvasKit, Map<string, RuntimeEffect>>();
const ScratchBuffers = new WeakMap<CanvasKit, { ptr: MallocObj; floats: number }>();

let sharedPackScratch: Float32Array | undefined;
let sharedMapScratch: Float32Array | undefined;
let sharedBlurScratch: Float32Array | undefined;

function getPackScratch(floats: number): Float32Array {
  if (floats <= MaxRetainedScratchFloats) {
    if (!sharedPackScratch || sharedPackScratch.length < floats) {
      sharedPackScratch = new Float32Array(floats);
    }
    return sharedPackScratch.subarray(0, floats);
  }
  return new Float32Array(floats);
}

function getMapScratch(floats: number): Float32Array {
  if (floats <= MaxRetainedScratchFloats) {
    if (!sharedMapScratch || sharedMapScratch.length < floats) {
      sharedMapScratch = new Float32Array(floats);
    }
    return sharedMapScratch.subarray(0, floats);
  }
  return new Float32Array(floats);
}

function getBlurScratch(floats: number): Float32Array {
  if (floats <= MaxRetainedScratchFloats) {
    if (!sharedBlurScratch || sharedBlurScratch.length < floats) {
      sharedBlurScratch = new Float32Array(floats);
    }
    return sharedBlurScratch.subarray(0, floats);
  }
  return new Float32Array(floats);
}

export interface LiquidGlassResult {
  readonly surface: Surface;
  /** Pixel bounds outside which `surface` is guaranteed transparent. */
  readonly rect: PixelRect;
}

interface TileRun {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  readonly kind: number;
}

interface HighlightSlot {
  readonly height: number;
  readonly invHeight: number;
  readonly cosSpread: number;
  readonly invSpread: number;
  readonly curve: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly opacity: number;
  readonly inset: number;
  readonly biasTerm: number;
}

interface PackedHighlights {
  readonly lit: boolean;
  readonly hasDarkLights: boolean;
  readonly hasShortLights: boolean;
  readonly hasLongLights: boolean;
  readonly minD: number;
  readonly maxD: number;
  readonly shortMaxD: number;
  readonly dark: HighlightSlot;
  readonly keyShort: HighlightSlot;
  readonly keyLong: HighlightSlot;
  readonly fillShort: HighlightSlot;
  readonly fillLong: HighlightSlot;
}

const GlassKind = {
  Empty: 0,
  IntConstNoShadow: 1,
  IntConstBlackShadow: 2,
  IntGeneral: 3,
  IntConstLongNoShadow: 4,
  IntConstLongBlackShadow: 5,
  IntGeneralLong: 6,
  EdgeBlurBrightOnly: 7,
  EdgeBlurDarkOnly: 8,
  EdgeBlurAll: 9,
  EdgeBlurUnlit: 10,
  EdgeFallbackBrightOnly: 11,
  EdgeFallbackDarkOnly: 12,
  EdgeFallbackAll: 13,
  EdgeFallbackUnlit: 14,
  EdgeNoShadowOffset: 8,
} as const;
const GlassKindCount = 24;

const BlurKind = {
  Empty: 0,
  Shadow: 1,
  DirectNoShadow: 2,
  DirectShadow: 3,
  RefractOpaqueNoShadow: 4,
  RefractOpaqueShadow: 5,
  RefractGeneral: 6,
  Full: 7,
} as const;

/**
 * Renders one glass layer. `layer` is the layer content and `background` the visible layers below it, both
 * premultiplied and as large as the icon; `shadow` is the layer's own shadow. Returns the premultiplied glass
 * layer, transparent outside the layer frame plus the highlight margin.
 */
export function renderLiquidGlass(
  layer: Surface,
  background: Surface,
  shadow: Surface | undefined,
  params: LiquidGlassParams,
): Surface {
  return renderLiquidGlassWithBounds(layer, background, shadow, params, false, getSkia()).surface;
}

/**
 * Also returns the tight non-empty pixel rect for compositing. A caller may
 * provide a cleared target, or reuse the layer itself when it owns the ink.
 * Background and shadow must remain independent of the target.
 */
export function renderLiquidGlassWithBounds(
  layer: Surface,
  background: Surface,
  shadow: Surface | undefined,
  params: LiquidGlassParams,
  reuseField = false,
  ck: CanvasKit = getSkia(),
  output: Surface = createSurface(layer.width),
): LiquidGlassResult {
  const size = layer.width;
  const inPlace = output.data === layer.data;
  if (inPlace) {
    LayerFields.delete(layer);
  }
  const emptyRect: PixelRect = { x0: 0, y0: 0, x1: 0, y1: 0 };
  const highlights = getHighlightUniforms(params, size);
  const packedLights = packActiveHighlights(highlights);
  const lit = packedLights.lit;
  const darklightInset = highlights[FirstDarklight * HighlightStride + 1] ?? 0;
  const outset =
    lit &&
    darklightInset < 0 &&
    (highlights[FirstDarklight * HighlightStride + 7] ?? 0) +
      (highlights[(FirstDarklight + 1) * HighlightStride + 7] ?? 0) >
      0;
  const refract = params.refractionStrengthPx !== 0;
  const useSdf = lit || refract;
  const [bx, by, bw, bh] = params.layerBounds;
  const marginPx = (SdfReach * size) / 1024 + 2;
  const margin = marginPx / size;
  const frameRect: PixelRect = {
    x0: Math.max(0, Math.floor((bx - margin) * size)),
    y0: Math.max(0, Math.floor((by - margin) * size)),
    x1: Math.min(size, Math.ceil((bx + bw + margin) * size)),
    y1: Math.min(size, Math.ceil((by + bh + margin) * size)),
  };
  if (frameRect.x1 <= frameRect.x0 || frameRect.y1 <= frameRect.y0) {
    if (inPlace) {
      output.data.fill(0);
    }
    return { surface: output, rect: emptyRect };
  }

  const layerData = layer.data;
  const inkRect = findAlphaBounds(layerData, size, frameRect);
  if (!inkRect) {
    if (inPlace) {
      output.data.fill(0);
    }
    return { surface: output, rect: emptyRect };
  }

  const heightPx = Math.max(1, params.refractionHeightPx);
  const saturationPx = RefractionSaturation * size;
  const highlightReach = lit ? Math.max(packedLights.maxD, -packedLights.minD, 5) : 0;
  const reachPx = Math.max(5, highlightReach, refract ? Math.min(heightPx, saturationPx) : 0) + 3;
  const outPad = Math.ceil(
    Math.max(marginPx, outset ? -darklightInset + 3 : 0, Math.min(SdfSmoothing * size, SdfSmoothingMax) * 3 + 2),
  );
  // Align origins to even pixels so 2 × 2 quad fwidth parity matches full-canvas coordinates.
  const rect: PixelRect = {
    x0: Math.max(frameRect.x0, inkRect.x0 - outPad) & ~1,
    y0: Math.max(frameRect.y0, inkRect.y0 - outPad) & ~1,
    x1: Math.min(size, Math.min(frameRect.x1, inkRect.x1 + outPad) + 1),
    y1: Math.min(size, Math.min(frameRect.y1, inkRect.y1 + outPad) + 1),
  };

  const hasBlur = params.blurRadiusPx > 0;
  const blurPad = hasBlur ? Math.ceil(params.blurRadiusPx * 3) + 2 : 0;
  const blurRect: PixelRect = hasBlur
    ? {
        x0: Math.max(frameRect.x0, rect.x0 - blurPad) & ~1,
        y0: Math.max(frameRect.y0, rect.y0 - blurPad) & ~1,
        x1: Math.min(size, Math.min(frameRect.x1, rect.x1 + blurPad) + 1),
        y1: Math.min(size, Math.min(frameRect.y1, rect.y1 + blurPad) + 1),
      }
    : rect;

  // Outside `inkRect ± max(outPad, 7)` the smoothed SDF distance is <= -6 so coverage is identically 0.
  const sdfPad = Math.max(outPad, MinSdfPad);
  const sdfRect: PixelRect =
    hasBlur && refract
      ? {
          x0: Math.max(blurRect.x0, inkRect.x0 - sdfPad) & ~1,
          y0: Math.max(blurRect.y0, inkRect.y0 - sdfPad) & ~1,
          x1: Math.min(blurRect.x1, Math.min(frameRect.x1, inkRect.x1 + sdfPad) + 1),
          y1: Math.min(blurRect.y1, Math.min(frameRect.y1, inkRect.y1 + sdfPad) + 1),
        }
      : rect;

  const precomputedCoverage = typeof params.paintAlpha !== 'object';
  const paintAlphaScalar = typeof params.paintAlpha === 'number' ? params.paintAlpha : 1;
  const fieldEntry = useSdf
    ? getLayerField(layer, sdfRect, reachPx, reuseField && !inPlace, params.paintAlpha)
    : undefined;
  const blur01 = Math.min(1, params.blurRadiusPx / ((Material.blurMax * size) / 1024));
  const blurW = blurRect.x1 - blurRect.x0;
  const blurH = blurRect.y1 - blurRect.y0;
  const useHalfBlur =
    hasBlur && params.blurRadiusPx >= HalfResBlurMinSigma && blurW >= HalfResBlurMinEdge && blurH >= HalfResBlurMinEdge;
  const blurScale = useHalfBlur ? 2 : 1;
  const bGridW = Math.ceil(blurW / blurScale);
  const bGridH = Math.ceil(blurH / blurScale);

  const transparent = Boolean(params.transparent);
  const spread = params.aberration * 0.25;
  const hasSpread = refract && spread > 0;
  const hasShadow = shadow !== undefined && params.shadowAlpha !== 0;
  const hasOverdraw = shadow !== undefined && params.overdrawAlpha !== 0;
  const needsShadowAny = hasShadow || hasOverdraw;
  const frost = blur01 * params.frostiness;
  const hasFrost = frost !== 0;
  const hasTranslucency = params.translucency !== 0;
  const clearMaskValue = params.clearMask ?? 0;
  const hasClearMask = clearMaskValue > 0;

  const frameX = bx * size;
  const frameY = by * size;
  const frameW = bw * size;
  const frameH = bh * size;
  const inspectShadowRect = hasBlur && !transparent && hasShadow ? blurRect : rect;
  const shadowInfo =
    needsShadowAny && shadow ? inspectShadow(shadow.data, size, inspectShadowRect) : { hasAny: false, isBlack: true };
  const effectiveHasShadow = hasShadow && shadowInfo.hasAny;
  const effectiveHasOverdraw = hasOverdraw && shadowInfo.hasAny;
  const effectiveShadowAny = effectiveHasShadow || effectiveHasOverdraw;

  const bgClampLo = size * 0.001;
  const bgClampHi = size * 0.999;
  const rayClampLoX = Math.max(frameX - 1, bgClampLo);
  const rayClampLoY = Math.max(frameY - 1, bgClampLo);
  const rayClampHiX = Math.min(frameX + frameW + 1, bgClampHi);
  const rayClampHiY = Math.min(frameY + frameH + 1, bgClampHi);

  const ownedResources: Array<{ delete(): void }> = [];
  function track<T extends { delete(): void }>(resource: T): T {
    ownedResources.push(resource);
    return resource;
  }

  try {
    let shadowImg: Image | undefined;
    let shadowRect: PixelRect = rect;
    const getShadowImage = (targetRect: PixelRect) => {
      if (!shadowImg && shadow) {
        shadowRect = targetRect;
        shadowImg = track(makeCroppedImage(ck, shadow.data, size, shadowRect));
      }
      return shadowImg;
    };

    let bgImg: Image | undefined;
    let bgRect: PixelRect | undefined;
    const ensureBgImage = (targetRect: PixelRect) => {
      if (bgImg && bgRect) {
        return { img: bgImg, rect: bgRect };
      }
      bgRect = targetRect;
      bgImg = track(makeCroppedImage(ck, background.data, size, bgRect));
      return { img: bgImg, rect: bgRect };
    };

    let blurredData: Float32Array | undefined;
    if (hasBlur) {
      const hasBlurShadow = !transparent && effectiveHasShadow;
      const blurPlan = prepareBlurPass({
        field: fieldEntry?.field,
        coverage: fieldEntry?.coverage,
        shadowData: hasBlurShadow ? shadow?.data : undefined,
        shadowBlack: shadowInfo.isBlack,
        shadowAlpha: params.shadowAlpha,
        size,
        blurRect,
        sdfRect,
        bGridW,
        bGridH,
        blurScale,
        frameX,
        frameY,
        frameW,
        frameH,
        bgClampLo,
        bgClampHi,
        rayClampLoX,
        rayClampLoY,
        rayClampHiX,
        rayClampHiY,
        refract,
        hasSpread,
        spread,
        strength: params.refractionStrengthPx,
        heightPx,
        saturationPx,
        transparent,
        hasBlurShadow,
      });

      if (blurPlan.runs.length === 0) {
        blurredData = getBlurScratch(bGridW * bGridH * 4).fill(0);
      } else {
        let blurBgRect: PixelRect;
        if (blurPlan.needsBg) {
          // If glass pass might also need bg (outset / transparent / possible fallback), union with rect bounds.
          const includeGlassRect = transparent || outset;
          const reqMinX = includeGlassRect ? Math.min(blurPlan.minBgX, rect.x0) : blurPlan.minBgX;
          const reqMinY = includeGlassRect ? Math.min(blurPlan.minBgY, rect.y0) : blurPlan.minBgY;
          const reqMaxX = includeGlassRect ? Math.max(blurPlan.maxBgX, rect.x1) : blurPlan.maxBgX;
          const reqMaxY = includeGlassRect ? Math.max(blurPlan.maxBgY, rect.y1) : blurPlan.maxBgY;
          blurBgRect = finalizeBgRect(reqMinX, reqMinY, reqMaxX, reqMaxY, size);
        } else {
          blurBgRect = { x0: 0, y0: 0, x1: 1, y1: 1 };
        }

        const bgEntry = blurPlan.needsBg ? ensureBgImage(blurBgRect) : undefined;
        const activeBgRect = bgEntry ? bgEntry.rect : blurBgRect;
        blurredData = renderBlurSource(
          ck,
          blurPlan,
          bgEntry?.img,
          blurPlan.needsShadowShader ? getShadowImage(blurRect) : undefined,
          activeBgRect,
          blurRect,
          bGridW,
          bGridH,
          blurScale,
          frameX,
          frameY,
          frameW,
          frameH,
          bgClampLo - activeBgRect.x0,
          bgClampLo - activeBgRect.y0,
          bgClampHi - activeBgRect.x0,
          bgClampHi - activeBgRect.y0,
          rayClampLoX - activeBgRect.x0,
          rayClampLoY - activeBgRect.y0,
          rayClampHiX - activeBgRect.x0,
          rayClampHiY - activeBgRect.y0,
          hasSpread,
          spread,
          transparent,
          hasBlurShadow,
          shadowInfo.isBlack,
          params.shadowAlpha,
        );
        blurPlanes(blurredData, bGridW, 4, params.blurRadiusPx / blurScale, { x0: 0, y0: 0, x1: bGridW, y1: bGridH });
      }
    }

    const blurredShader = blurredData
      ? track(
          makeImageShader(ck, blurredData, bGridW, bGridH, useHalfBlur, [
            blurScale,
            0,
            -(rect.x0 - blurRect.x0),
            0,
            blurScale,
            -(rect.y0 - blurRect.y0),
            0,
            0,
            1,
          ]),
        )
      : undefined;

    renderGlassPass({
      ck,
      output,
      layerData,
      backgroundData: background.data,
      shadowData: effectiveShadowAny ? shadow?.data : undefined,
      shadowBlack: shadowInfo.isBlack,
      size,
      rect,
      sdfRect,
      blurRect,
      bGridW,
      bGridH,
      blurScale,
      blurredData,
      blurredShader,
      field: fieldEntry?.field,
      coverage: fieldEntry?.coverage,
      paintAlpha: params.paintAlpha,
      precomputedCoverage,
      paintAlphaScalar,
      useSdf,
      hasBlur,
      refract,
      hasSpread,
      spread,
      strength: params.refractionStrengthPx,
      heightPx,
      saturationPx,
      transparent,
      hasClearMask,
      clearMaskValue,
      hasShadow: effectiveHasShadow,
      hasOverdraw: effectiveHasOverdraw,
      shadowAlpha: params.shadowAlpha,
      overdrawAlpha: params.overdrawAlpha,
      hasFrost,
      frost,
      tint: params.darkMode ? [0.08, 0.08, 0.12] : [1, 1, 1],
      hasTranslucency,
      translucency: params.translucency,
      frameY,
      frameH,
      bgClampLo,
      bgClampHi,
      rayClampLoX,
      rayClampLoY,
      rayClampHiX,
      rayClampHiY,
      outset,
      packedLights,
      ensureBgImage,
      existingShadow: shadowImg,
      shadowRect,
      existingBgRect: bgRect,
    });

    return { surface: output, rect };
  } finally {
    for (let i = ownedResources.length - 1; i >= 0; i--) {
      ownedResources[i]?.delete();
    }
  }
}

// ── Shadow inspection ──

interface ShadowInspection {
  readonly hasAny: boolean;
  readonly isBlack: boolean;
}

function inspectShadow(data: Float32Array, size: number, rect: PixelRect): ShadowInspection {
  const u32 = new Uint32Array(data.buffer, data.byteOffset, data.length);
  let hasAny = false;
  for (let y = rect.y0; y < rect.y1; y++) {
    let i = (y * size + rect.x0) * 4;
    const end = (y * size + rect.x1) * 4;
    for (; i < end; i += 4) {
      const rgb = ((u32[i] ?? 0) | (u32[i + 1] ?? 0) | (u32[i + 2] ?? 0)) & FloatAbsMask;
      if (rgb !== 0) {
        return { hasAny: true, isBlack: false };
      }
      if (((u32[i + 3] ?? 0) & FloatAbsMask) !== 0) {
        hasAny = true;
      }
    }
  }
  return { hasAny, isBlack: true };
}

function finalizeBgRect(minX: number, minY: number, maxX: number, maxY: number, size: number): PixelRect {
  const x0 = Math.max(0, Math.floor(minX) - 1);
  const y0 = Math.max(0, Math.floor(minY) - 1);
  const x1 = Math.min(size, Math.ceil(maxX) + 2);
  const y1 = Math.min(size, Math.ceil(maxY) + 2);
  if (x1 <= x0 || y1 <= y0) {
    return { x0: 0, y0: 0, x1: Math.min(1, size), y1: Math.min(1, size) };
  }
  if ((x1 - x0) * (y1 - y0) >= size * size * FullCropRatio) {
    return { x0: 0, y0: 0, x1: size, y1: size };
  }
  return { x0, y0, x1, y1 };
}

// ── Blur Source Pass ──

interface BlurPlanInput {
  readonly field: SdfField | undefined;
  readonly coverage: Float32Array | undefined;
  readonly shadowData: Float32Array | undefined;
  readonly shadowBlack: boolean;
  readonly shadowAlpha: number;
  readonly size: number;
  readonly blurRect: PixelRect;
  readonly sdfRect: PixelRect;
  readonly bGridW: number;
  readonly bGridH: number;
  readonly blurScale: number;
  readonly frameX: number;
  readonly frameY: number;
  readonly frameW: number;
  readonly frameH: number;
  readonly bgClampLo: number;
  readonly bgClampHi: number;
  readonly rayClampLoX: number;
  readonly rayClampLoY: number;
  readonly rayClampHiX: number;
  readonly rayClampHiY: number;
  readonly refract: boolean;
  readonly hasSpread: boolean;
  readonly spread: number;
  readonly strength: number;
  readonly heightPx: number;
  readonly saturationPx: number;
  readonly transparent: boolean;
  readonly hasBlurShadow: boolean;
}

interface BlurPlan {
  readonly runs: Array<TileRun>;
  readonly refMap: Float32Array | undefined;
  readonly needsBg: boolean;
  readonly needsShadowShader: boolean;
  readonly directInBounds: boolean;
  readonly raysInBounds: boolean;
  readonly minBgX: number;
  readonly minBgY: number;
  readonly maxBgX: number;
  readonly maxBgY: number;
}

function prepareBlurPass(input: BlurPlanInput): BlurPlan {
  const {
    field,
    coverage,
    shadowData,
    shadowBlack,
    shadowAlpha,
    size,
    blurRect,
    sdfRect,
    bGridW,
    bGridH,
    blurScale,
    frameX,
    frameY,
    frameW,
    frameH,
    bgClampLo,
    bgClampHi,
    rayClampLoX,
    rayClampLoY,
    rayClampHiX,
    rayClampHiY,
    refract,
    hasSpread,
    spread,
    strength,
    heightPx,
    saturationPx,
    transparent,
    hasBlurShadow,
  } = input;

  const frameX1 = frameX + frameW;
  const frameY1 = frameY + frameH;
  const cols = Math.ceil(bGridW / TileSize);
  const rows = Math.ceil(bGridH / TileSize);
  const sdfW = sdfRect.x1 - sdfRect.x0;
  const sdfH = sdfRect.y1 - sdfRect.y0;
  const sdfOffX = blurRect.x0 - sdfRect.x0;
  const sdfOffY = blurRect.y0 - sdfRect.y0;
  const invHeightPx = 1 / heightPx;
  const refractCutoff = Math.min(heightPx, saturationPx);
  const dist = field?.distance;
  const normalX = field?.normalX;
  const normalY = field?.normalY;

  const needRefMap =
    refract && dist !== undefined && normalX !== undefined && normalY !== undefined && coverage !== undefined;
  // Absolute canvas coords stored temporarily; shifted to bgRect-relative right before uploading refMap!
  const refMap = needRefMap ? getMapScratch(bGridW * bGridH * 4) : undefined;

  let needsBg = false;
  let needsShadowShader = false;
  let directInBounds = true;
  let raysInBounds = true;
  let minBgX = Number.POSITIVE_INFINITY;
  let minBgY = Number.POSITIVE_INFINITY;
  let maxBgX = Number.NEGATIVE_INFINITY;
  let maxBgY = Number.NEGATIVE_INFINITY;
  const runs: Array<TileRun> = [];
  const lastByColumn: Array<TileRun | undefined> = [];

  for (let ty = 0; ty < rows; ty++) {
    const gy0 = ty * TileSize;
    const gy1 = Math.min(bGridH, gy0 + TileSize);
    const pY0 = blurRect.y0 + (gy0 + 0.5) * blurScale;
    const pY1 = blurRect.y0 + (gy1 - 0.5) * blurScale;
    if (pY1 < frameY || pY0 > frameY1) {
      continue;
    }
    const yInsideFrame = pY0 >= frameY && pY1 <= frameY1;
    let runStart = -1;
    let runKind = 0;

    for (let tx = 0; tx < cols; tx++) {
      const gx0 = tx * TileSize;
      const gx1 = Math.min(bGridW, gx0 + TileSize);
      const pX0 = blurRect.x0 + (gx0 + 0.5) * blurScale;
      const pX1 = blurRect.x0 + (gx1 - 0.5) * blurScale;

      let kind: number;
      if (pX1 < frameX || pX0 > frameX1) {
        kind = BlurKind.Empty;
      } else {
        const tileInsideFrame = yInsideFrame && pX0 >= frameX && pX1 <= frameX1;
        let tileHasShadow = false;
        if (hasBlurShadow && shadowData) {
          for (let gy = gy0; gy < gy1 && !tileHasShadow; gy++) {
            const sy = blurRect.y0 + gy * blurScale;
            const sRow = sy * size;
            for (let gx = gx0; gx < gx1; gx++) {
              const sx = blurRect.x0 + gx * blurScale;
              const si = (sRow + sx) * 4;
              if (
                (shadowData[si + 3] ?? 0) !== 0 ||
                (!shadowBlack &&
                  ((shadowData[si] ?? 0) !== 0 || (shadowData[si + 1] ?? 0) !== 0 || (shadowData[si + 2] ?? 0) !== 0))
              ) {
                tileHasShadow = true;
                break;
              }
            }
          }
        }

        if (!needRefMap || !refMap || !dist || !normalX || !normalY || !coverage) {
          // No refraction: direct or frame-boundary full.
          if (tileInsideFrame) {
            kind = tileHasShadow ? BlurKind.DirectShadow : BlurKind.DirectNoShadow;
            if (tileHasShadow) {
              needsShadowShader = true;
            }
            if (pX0 < bgClampLo || pX1 > bgClampHi || pY0 < bgClampLo || pY1 > bgClampHi) {
              directInBounds = false;
            }
          } else {
            kind = BlurKind.Full;
            if (hasBlurShadow) {
              needsShadowShader = true;
            }
          }
          needsBg = true;
          const cx0 = Math.max(bgClampLo, Math.min(bgClampHi, pX0));
          const cy0 = Math.max(bgClampLo, Math.min(bgClampHi, pY0));
          const cx1 = Math.max(bgClampLo, Math.min(bgClampHi, pX1));
          const cy1 = Math.max(bgClampLo, Math.min(bgClampHi, pY1));
          if (cx0 < minBgX) {
            minBgX = cx0;
          }
          if (cy0 < minBgY) {
            minBgY = cy0;
          }
          if (cx1 > maxBgX) {
            maxBgX = cx1;
          }
          if (cy1 > maxBgY) {
            maxBgY = cy1;
          }
        } else {
          // Check if tile is completely outside sdfRect -> coverage is identically 0!
          const fxMin = gx0 * blurScale + sdfOffX;
          const fxMax = (gx1 - 1) * blurScale + sdfOffX;
          const fyMin = gy0 * blurScale + sdfOffY;
          const fyMax = (gy1 - 1) * blurScale + sdfOffY;
          if (fxMax < 0 || fxMin >= sdfW || fyMax < 0 || fyMin >= sdfH) {
            if (tileInsideFrame && tileHasShadow) {
              kind = BlurKind.Shadow;
              needsShadowShader = true;
            } else if (!tileInsideFrame && tileHasShadow) {
              // Partially outside frame with shadow: mark outside-frame pixels in refMap as -1.
              for (let gy = gy0; gy < gy1; gy++) {
                const py = blurRect.y0 + (gy + 0.5) * blurScale;
                const yOut = py < frameY || py > frameY1;
                const rRow = gy * bGridW;
                for (let gx = gx0; gx < gx1; gx++) {
                  const px = blurRect.x0 + (gx + 0.5) * blurScale;
                  refMap[(rRow + gx) * 4 + 3] = yOut || px < frameX || px > frameX1 ? -1 : 0;
                }
              }
              kind = BlurKind.RefractGeneral;
              needsShadowShader = true;
            } else {
              kind = BlurKind.Empty;
            }
          } else {
            let allEmpty = true;
            let allDirect = tileInsideFrame;
            let allFullRefract = tileInsideFrame && !transparent && !hasSpread && (!tileHasShadow || shadowBlack);
            let tileRaysInBounds = true;

            for (let gy = gy0; gy < gy1; gy++) {
              const py = blurRect.y0 + (gy + 0.5) * blurScale;
              const yOut = !tileInsideFrame && (py < frameY || py > frameY1);
              const fy = gy * blurScale + sdfOffY;
              const fyValid = fy >= 0 && fy < sdfH;
              const sdfRow = fy * sdfW;
              const rRow = gy * bGridW;
              const sy = blurRect.y0 + gy * blurScale;
              const sRow = sy * size;

              for (let gx = gx0; gx < gx1; gx++) {
                const px = blurRect.x0 + (gx + 0.5) * blurScale;
                const ro = (rRow + gx) * 4;
                if (yOut || (!tileInsideFrame && (px < frameX || px > frameX1))) {
                  refMap[ro + 3] = -1;
                  allDirect = false;
                  allFullRefract = false;
                  continue;
                }
                const fx = gx * blurScale + sdfOffX;
                if (!fyValid || fx < 0 || fx >= sdfW) {
                  refMap[ro + 3] = 0;
                  allDirect = false;
                  allFullRefract = false;
                  continue;
                }
                const si = sdfRow + fx;
                const mask = coverage[si] ?? 0;
                if (mask <= 0) {
                  refMap[ro + 3] = 0;
                  allDirect = false;
                  allFullRefract = false;
                  continue;
                }
                allEmpty = false;
                if (mask < 1) {
                  allDirect = false;
                  allFullRefract = false;
                }

                const d = dist[si] ?? 0;
                let dx = 0;
                let dy = 0;
                let isRefracted = false;
                if (d < refractCutoff) {
                  const uRaw = d * invHeightPx;
                  const u = 1 - (uRaw <= 0 ? 0 : uRaw >= 1 ? 1 : uRaw);
                  let inner = 1;
                  if (d > heightPx - 5) {
                    const nfx = (fx & 1) === 0 ? (fx + 1 < sdfW ? fx + 1 : fx) : fx - 1;
                    const nfy = (fy & 1) === 0 ? (fy + 1 < sdfH ? fy + 1 : fy) : fy - 1;
                    const dCap = d < saturationPx ? d : saturationPx;
                    const nxD = dist[sdfRow + nfx] ?? 0;
                    const nyD = dist[nfy * sdfW + fx] ?? 0;
                    const dw = Math.max(
                      Math.abs((nxD < saturationPx ? nxD : saturationPx) - dCap) +
                        Math.abs((nyD < saturationPx ? nyD : saturationPx) - dCap),
                      Epsilon,
                    );
                    const ir = (heightPx - d) / dw + 0.5;
                    inner = ir <= 0 ? 0 : ir >= 1 ? 1 : ir;
                  }
                  const sq = 1 - u * u;
                  const scale = -strength * (1 - Math.sqrt(sq > 0 ? sq : 0)) * inner;
                  dx = (normalX[si] ?? 0) * scale;
                  dy = (normalY[si] ?? 0) * scale;
                  isRefracted = dx !== 0 || dy !== 0;
                }

                if (isRefracted) {
                  allDirect = false;
                  if (hasSpread) {
                    refMap[ro] = dx;
                    refMap[ro + 1] = dy;
                    const maxMul = 1 + spread;
                    const r1x = Math.max(rayClampLoX, Math.min(rayClampHiX, px + dx * maxMul - 0.375));
                    const r2x = Math.max(rayClampLoX, Math.min(rayClampHiX, px + dx * maxMul + 0.375));
                    const r1y = Math.max(rayClampLoY, Math.min(rayClampHiY, py + dy * maxMul - 0.375));
                    const r2y = Math.max(rayClampLoY, Math.min(rayClampHiY, py + dy * maxMul + 0.375));
                    const r3x = Math.max(rayClampLoX, Math.min(rayClampHiX, px + dx * (1 - spread) - 0.375));
                    const r4x = Math.max(rayClampLoX, Math.min(rayClampHiX, px + dx * (1 - spread) + 0.375));
                    const r3y = Math.max(rayClampLoY, Math.min(rayClampHiY, py + dy * (1 - spread) - 0.375));
                    const r4y = Math.max(rayClampLoY, Math.min(rayClampHiY, py + dy * (1 - spread) + 0.375));
                    const loX = Math.min(r1x, r2x, r3x, r4x);
                    const hiX = Math.max(r1x, r2x, r3x, r4x);
                    const loY = Math.min(r1y, r2y, r3y, r4y);
                    const hiY = Math.max(r1y, r2y, r3y, r4y);
                    if (loX < minBgX) {
                      minBgX = loX;
                    }
                    if (loY < minBgY) {
                      minBgY = loY;
                    }
                    if (hiX > maxBgX) {
                      maxBgX = hiX;
                    }
                    if (hiY > maxBgY) {
                      maxBgY = hiY;
                    }
                  } else {
                    const rx = px + dx;
                    const ry = py + dy;
                    refMap[ro] = rx;
                    refMap[ro + 1] = ry;
                    if (
                      rx - 0.375 < rayClampLoX ||
                      rx + 0.375 > rayClampHiX ||
                      ry - 0.375 < rayClampLoY ||
                      ry + 0.375 > rayClampHiY
                    ) {
                      tileRaysInBounds = false;
                    }
                    const cx0 = Math.max(rayClampLoX, Math.min(rayClampHiX, rx - 0.375));
                    const cy0 = Math.max(rayClampLoY, Math.min(rayClampHiY, ry - 0.375));
                    const cx1 = Math.max(rayClampLoX, Math.min(rayClampHiX, rx + 0.375));
                    const cy1 = Math.max(rayClampLoY, Math.min(rayClampHiY, ry + 0.375));
                    if (cx0 < minBgX) {
                      minBgX = cx0;
                    }
                    if (cy0 < minBgY) {
                      minBgY = cy0;
                    }
                    if (cx1 > maxBgX) {
                      maxBgX = cx1;
                    }
                    if (cy1 > maxBgY) {
                      maxBgY = cy1;
                    }
                  }
                  refMap[ro + 2] = 1;
                } else {
                  allFullRefract = false;
                  refMap[ro] = px;
                  refMap[ro + 1] = py;
                  refMap[ro + 2] = 0;
                  const cx = Math.max(bgClampLo, Math.min(bgClampHi, px));
                  const cy = Math.max(bgClampLo, Math.min(bgClampHi, py));
                  if (cx < minBgX) {
                    minBgX = cx;
                  }
                  if (cy < minBgY) {
                    minBgY = cy;
                  }
                  if (cx > maxBgX) {
                    maxBgX = cx;
                  }
                  if (cy > maxBgY) {
                    maxBgY = cy;
                  }
                }
                refMap[ro + 3] = mask;

                // Keep shadow scale ready in channel 2 when tile might qualify for RefractOpaqueShadow.
                if (allFullRefract && tileHasShadow && shadowData) {
                  const sx = blurRect.x0 + gx * blurScale;
                  refMap[ro + 2] = 1 - (shadowData[(sRow + sx) * 4 + 3] ?? 0) * shadowAlpha;
                }
              }
            }

            if (allEmpty) {
              if (tileInsideFrame && tileHasShadow) {
                kind = BlurKind.Shadow;
                needsShadowShader = true;
              } else if (!tileInsideFrame && tileHasShadow) {
                kind = BlurKind.RefractGeneral;
                needsShadowShader = true;
              } else {
                kind = BlurKind.Empty;
              }
            } else if (allDirect) {
              kind = tileHasShadow ? BlurKind.DirectShadow : BlurKind.DirectNoShadow;
              needsBg = true;
              if (tileHasShadow) {
                needsShadowShader = true;
              }
              if (pX0 < bgClampLo || pX1 > bgClampHi || pY0 < bgClampLo || pY1 > bgClampHi) {
                directInBounds = false;
              }
            } else if (allFullRefract) {
              kind = tileHasShadow ? BlurKind.RefractOpaqueShadow : BlurKind.RefractOpaqueNoShadow;
              needsBg = true;
              if (!tileRaysInBounds) {
                raysInBounds = false;
              }
            } else {
              kind = BlurKind.RefractGeneral;
              needsBg = true;
              if (tileHasShadow) {
                needsShadowShader = true;
              }
              // Restore refMap[ro + 2] = 1 for any refracted pixels if tileHasShadow overwrote earlier pixels before allFullRefract turned false!
              if (tileHasShadow && shadowBlack && !hasSpread) {
                for (let gy = gy0; gy < gy1; gy++) {
                  const rRow = gy * bGridW;
                  for (let gx = gx0; gx < gx1; gx++) {
                    const ro = (rRow + gx) * 4;
                    if ((refMap[ro + 2] ?? 0) > 0) {
                      refMap[ro + 2] = 1;
                    }
                  }
                }
              }
            }
          }
        }
      }

      if (kind !== runKind) {
        if (runKind !== BlurKind.Empty) {
          appendRun(runs, lastByColumn, runStart, gy0, gx0, gy1, runKind);
        }
        runStart = tx;
        runKind = kind;
      }
    }
    if (runKind !== BlurKind.Empty) {
      appendRun(runs, lastByColumn, runStart, gy0, bGridW, gy1, runKind);
    }
  }

  return {
    runs,
    refMap,
    needsBg,
    needsShadowShader,
    directInBounds,
    raysInBounds,
    minBgX,
    minBgY,
    maxBgX,
    maxBgY,
  };
}

function renderBlurSource(
  ck: CanvasKit,
  plan: BlurPlan,
  bgImg: Image | undefined,
  shadowImg: Image | undefined,
  bgRect: PixelRect,
  blurRect: PixelRect,
  bGridW: number,
  bGridH: number,
  blurScale: number,
  frameX: number,
  frameY: number,
  frameW: number,
  frameH: number,
  directLoX: number,
  directLoY: number,
  directHiX: number,
  directHiY: number,
  rayLoX: number,
  rayLoY: number,
  rayHiX: number,
  rayHiY: number,
  hasSpread: boolean,
  spread: number,
  transparent: boolean,
  hasBlurShadow: boolean,
  blackShadow: boolean,
  shadowAlpha: number,
): Float32Array {
  const result = getBlurScratch(bGridW * bGridH * 4);
  const { runs } = plan;
  if (runs.length === 0) {
    return result.fill(0);
  }

  let needShadow = false;
  let needDirectNoShadow = false;
  let needDirectShadow = false;
  let needRefractOpaqueNoShadow = false;
  let needRefractOpaqueShadow = false;
  let needRefractGeneral = false;
  let needFull = false;
  for (const r of runs) {
    switch (r.kind) {
      case BlurKind.Shadow:
        needShadow = true;
        break;
      case BlurKind.DirectNoShadow:
        needDirectNoShadow = true;
        break;
      case BlurKind.DirectShadow:
        needDirectShadow = true;
        break;
      case BlurKind.RefractOpaqueNoShadow:
        needRefractOpaqueNoShadow = true;
        break;
      case BlurKind.RefractOpaqueShadow:
        needRefractOpaqueShadow = true;
        break;
      case BlurKind.RefractGeneral:
        needRefractGeneral = true;
        break;
      case BlurKind.Full:
        needFull = true;
        break;
    }
  }

  const needRefMapShader = needRefractOpaqueNoShadow || needRefractOpaqueShadow || needRefractGeneral;
  if (needRefMapShader && plan.refMap && !hasSpread && (bgRect.x0 !== 0 || bgRect.y0 !== 0)) {
    const ox = bgRect.x0;
    const oy = bgRect.y0;
    const rm = plan.refMap;
    for (const r of runs) {
      if (
        r.kind !== BlurKind.RefractOpaqueNoShadow &&
        r.kind !== BlurKind.RefractOpaqueShadow &&
        r.kind !== BlurKind.RefractGeneral
      ) {
        continue;
      }
      for (let gy = r.y0; gy < r.y1; gy++) {
        let o = (gy * bGridW + r.x0) * 4;
        const end = (gy * bGridW + r.x1) * 4;
        for (; o < end; o += 4) {
          rm[o] = (rm[o] ?? 0) - ox;
          rm[o + 1] = (rm[o + 1] ?? 0) - oy;
        }
      }
    }
  }

  return withScratchSurface(ck, bGridW, bGridH, (canvas, flushAndRead) => {
    const resources: Array<{ delete(): void }> = [];
    const trackRes = <T extends { delete(): void }>(res: T): T => {
      resources.push(res);
      return res;
    };
    try {
      const bgBlurOriginX = blurRect.x0 - bgRect.x0;
      const bgBlurOriginY = blurRect.y0 - bgRect.y0;

      const bgUnshifted =
        bgImg &&
        (needRefractOpaqueNoShadow ||
          needRefractOpaqueShadow ||
          needRefractGeneral ||
          needFull ||
          ((needDirectNoShadow || needDirectShadow) && !plan.directInBounds))
          ? trackRes(
              bgImg.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None),
            )
          : undefined;

      const bgDirectMatrix =
        bgImg && (needDirectNoShadow || needDirectShadow) && plan.directInBounds
          ? trackRes(
              bgImg.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None, [
                1 / blurScale,
                0,
                -bgBlurOriginX / blurScale,
                0,
                1 / blurScale,
                -bgBlurOriginY / blurScale,
                0,
                0,
                1,
              ]),
            )
          : undefined;

      const shadowShift = 0.5 * (blurScale - 1);
      const shadowGridShader =
        shadowImg && (needShadow || needDirectShadow || (hasBlurShadow && (needRefractGeneral || needFull)))
          ? trackRes(
              shadowImg.makeShaderOptions(
                ck.TileMode.Clamp,
                ck.TileMode.Clamp,
                ck.FilterMode.Nearest,
                ck.MipmapMode.None,
                blurScale === 1
                  ? undefined
                  : [1 / blurScale, 0, shadowShift / blurScale, 0, 1 / blurScale, shadowShift / blurScale, 0, 0, 1],
              ),
            )
          : undefined;

      const refMapShader =
        needRefMapShader && plan.refMap ? trackRes(makeImageShader(ck, plan.refMap, bGridW, bGridH, false)) : undefined;

      const paints: Array<Paint | undefined> = Array.from({ length: 8 });

      if (needShadow && shadowGridShader) {
        const v: BlurShaderVariant = {
          mode: 'shadow',
          spread: false,
          transparent,
          hasShadow: true,
          blackShadow,
          inBounds: true,
        };
        paints[BlurKind.Shadow] = createRuntimePaint(
          ck,
          getBlurShaderKey(v),
          () => buildBlurSourceShader(v),
          [shadowAlpha],
          [shadowGridShader],
          resources,
        );
      }

      const buildDirectPaint = (withShadow: boolean) => {
        const bgSh = plan.directInBounds ? bgDirectMatrix : bgUnshifted;
        if (!bgSh) {
          return undefined;
        }
        const v: BlurShaderVariant = {
          mode: 'direct',
          spread: false,
          transparent,
          hasShadow: withShadow,
          blackShadow,
          inBounds: plan.directInBounds,
        };
        const u: Array<number> = plan.directInBounds
          ? []
          : [bgBlurOriginX, bgBlurOriginY, directLoX, directLoY, directHiX, directHiY, blurScale];
        const ch: Array<Shader> = [bgSh];
        if (withShadow && shadowGridShader) {
          u.push(shadowAlpha);
          ch.push(shadowGridShader);
        }
        return createRuntimePaint(ck, getBlurShaderKey(v), () => buildBlurSourceShader(v), u, ch, resources);
      };
      if (needDirectNoShadow) {
        paints[BlurKind.DirectNoShadow] = buildDirectPaint(false);
      }
      if (needDirectShadow) {
        paints[BlurKind.DirectShadow] = buildDirectPaint(true);
      }

      const buildRefractOpaquePaint = (withShadow: boolean) => {
        if (!bgUnshifted || !refMapShader) {
          return undefined;
        }
        const v: BlurShaderVariant = {
          mode: 'refractOpaque',
          spread: false,
          transparent: false,
          hasShadow: withShadow,
          blackShadow: true,
          inBounds: plan.raysInBounds,
        };
        const u = plan.raysInBounds ? [] : [rayLoX, rayLoY, rayHiX, rayHiY];
        return createRuntimePaint(
          ck,
          getBlurShaderKey(v),
          () => buildBlurSourceShader(v),
          u,
          [bgUnshifted, refMapShader],
          resources,
        );
      };
      if (needRefractOpaqueNoShadow) {
        paints[BlurKind.RefractOpaqueNoShadow] = buildRefractOpaquePaint(false);
      }
      if (needRefractOpaqueShadow) {
        paints[BlurKind.RefractOpaqueShadow] = buildRefractOpaquePaint(true);
      }

      if (needRefractGeneral && bgUnshifted && refMapShader) {
        const withSh = hasBlurShadow && shadowGridShader !== undefined;
        const v: BlurShaderVariant = {
          mode: 'refractGeneral',
          spread: hasSpread,
          transparent,
          hasShadow: withSh,
          blackShadow,
          inBounds: false,
        };
        const u: Array<number> = [];
        if (hasSpread) {
          u.push(bgBlurOriginX, bgBlurOriginY, blurScale);
        }
        u.push(directLoX, directLoY, directHiX, directHiY, rayLoX, rayLoY, rayHiX, rayHiY);
        if (hasSpread) {
          u.push(spread);
        }
        const ch: Array<Shader> = [bgUnshifted, refMapShader];
        if (withSh && shadowGridShader) {
          u.push(shadowAlpha);
          ch.push(shadowGridShader);
        }
        paints[BlurKind.RefractGeneral] = createRuntimePaint(
          ck,
          getBlurShaderKey(v),
          () => buildBlurSourceShader(v),
          u,
          ch,
          resources,
        );
      }

      if (needFull && bgUnshifted) {
        const withSh = hasBlurShadow && shadowGridShader !== undefined;
        const v: BlurShaderVariant = {
          mode: 'full',
          spread: false,
          transparent,
          hasShadow: withSh,
          blackShadow,
          inBounds: false,
        };
        const u = [
          frameX,
          frameY,
          frameW,
          frameH,
          blurRect.x0,
          blurRect.y0,
          bgRect.x0,
          bgRect.y0,
          directLoX,
          directLoY,
          directHiX,
          directHiY,
          blurScale,
        ];
        const ch: Array<Shader> = [bgUnshifted];
        if (withSh && shadowGridShader) {
          u.push(shadowAlpha);
          ch.push(shadowGridShader);
        }
        paints[BlurKind.Full] = createRuntimePaint(
          ck,
          getBlurShaderKey(v),
          () => buildBlurSourceShader(v),
          u,
          ch,
          resources,
        );
      }

      drawRuns(canvas, runs, paints);
      result.set(flushAndRead());
      return result;
    } finally {
      for (let i = resources.length - 1; i >= 0; i--) {
        resources[i]?.delete();
      }
    }
  });
}

// ── Main Glass Pass ──

interface GlassPassInput {
  readonly ck: CanvasKit;
  readonly output: Surface;
  readonly layerData: Float32Array;
  readonly backgroundData: Float32Array;
  readonly shadowData: Float32Array | undefined;
  readonly shadowBlack: boolean;
  readonly size: number;
  readonly rect: PixelRect;
  readonly sdfRect: PixelRect;
  readonly blurRect: PixelRect;
  readonly bGridW: number;
  readonly bGridH: number;
  readonly blurScale: number;
  readonly blurredData: Float32Array | undefined;
  readonly blurredShader: Shader | undefined;
  readonly field: SdfField | undefined;
  readonly coverage: Float32Array | undefined;
  readonly paintAlpha: LiquidGlassParams['paintAlpha'];
  readonly precomputedCoverage: boolean;
  readonly paintAlphaScalar: number;
  readonly useSdf: boolean;
  readonly hasBlur: boolean;
  readonly refract: boolean;
  readonly hasSpread: boolean;
  readonly spread: number;
  readonly strength: number;
  readonly heightPx: number;
  readonly saturationPx: number;
  readonly transparent: boolean;
  readonly hasClearMask: boolean;
  readonly clearMaskValue: number;
  readonly hasShadow: boolean;
  readonly hasOverdraw: boolean;
  readonly shadowAlpha: number;
  readonly overdrawAlpha: number;
  readonly hasFrost: boolean;
  readonly frost: number;
  readonly tint: readonly [number, number, number];
  readonly hasTranslucency: boolean;
  readonly translucency: number;
  readonly frameY: number;
  readonly frameH: number;
  readonly bgClampLo: number;
  readonly bgClampHi: number;
  readonly rayClampLoX: number;
  readonly rayClampLoY: number;
  readonly rayClampHiX: number;
  readonly rayClampHiY: number;
  readonly outset: boolean;
  readonly packedLights: PackedHighlights;
  readonly ensureBgImage: (rect: PixelRect) => { img: Image; rect: PixelRect };
  readonly existingShadow: Image | undefined;
  readonly shadowRect: PixelRect;
  readonly existingBgRect: PixelRect | undefined;
}

interface GlassTilePlan {
  readonly runs: Array<TileRun>;
  readonly hlData: Float32Array | undefined;
  readonly refInkR: number;
  readonly refInkG: number;
  readonly refInkB: number;
  readonly refInkA: number;
  readonly hasConstInk: boolean;
  readonly needsLayerShader: boolean;
  readonly needsHlShader: boolean;
  readonly needsFieldShader: boolean;
  readonly needsBgShader: boolean;
  readonly needsShadowShader: boolean;
  readonly anyFallback: boolean;
}

// Match the float32 rounding of the Skia shader, including the intermediate
// products. Double precision here can shift a final 8-bit channel by one.
const f32 = Math.fround;

function lightBand(height: number, d: number, invAa: number) {
  return f32(clamp01(f32(f32(d * invAa) + 0.5)) * clamp01(f32(f32(f32(height - d) * invAa) + 0.5)));
}

function evalHighlightSlot(slot: HighlightSlot, d: number, dotVal: number, band: number): number {
  const raw = f32(f32(dotVal - slot.cosSpread) * slot.invSpread);
  if (raw <= 0) {
    return 0;
  }
  const clampedRaw = raw >= 1 ? 1 : raw;
  const dt = f32(d * slot.invHeight);
  const clampedDt = dt <= 0 ? 0 : dt >= 1 ? 1 : dt;
  const facing = f32(clampedRaw * f32(1 - f32(clampedDt * slot.curve)));
  const denom = f32(1 + f32(f32(1 - facing) * slot.biasTerm));
  return f32(f32(f32(band * facing) * slot.opacity) / Math.max(denom, MinBiasDenom));
}

function prepareGlassTiles(
  input: GlassPassInput,
  top: number,
  end: number,
  previous: GlassTilePlan | undefined,
): GlassTilePlan {
  const {
    rect,
    sdfRect,
    blurRect,
    bGridW,
    bGridH,
    blurScale,
    blurredData,
    layerData,
    shadowData,
    shadowBlack,
    size,
    field,
    coverage,
    paintAlpha,
    precomputedCoverage,
    paintAlphaScalar,
    useSdf,
    hasBlur,
    refract,
    transparent,
    hasClearMask,
    hasShadow,
    hasOverdraw,
    outset,
    packedLights,
  } = input;

  const width = rect.x1 - rect.x0;
  const height = end - top;
  const cols = Math.ceil(width / TileSize);
  const rows = Math.ceil(end / TileSize);
  const sdfW = sdfRect.x1 - sdfRect.x0;
  const sdfDx = rect.x0 - sdfRect.x0;
  const sdfDy = rect.y0 - sdfRect.y0;
  const blurDx = rect.x0 - blurRect.x0;
  const blurDy = rect.y0 - blurRect.y0;
  const dist = field?.distance;
  const normalX = field?.normalX;
  const normalY = field?.normalY;
  const lit = packedLights.lit;
  const hasDarkLights = packedLights.hasDarkLights;
  const hasShortLights = packedLights.hasShortLights;
  const hasLongLights = packedLights.hasLongLights;
  const minD = packedLights.minD;
  const maxD = packedLights.maxD;
  const shortMaxD = packedLights.shortMaxD;
  const darkSlot = packedLights.dark;
  const keyShort = packedLights.keyShort;
  const keyLong = packedLights.keyLong;
  const fillShort = packedLights.fillShort;
  const fillLong = packedLights.fillLong;
  const paintArr = typeof paintAlpha === 'object' ? paintAlpha : undefined;
  const refractCutoff = !hasBlur && refract ? Math.min(input.heightPx, input.saturationPx) : 0;
  const canUseInterior = useSdf && !transparent && !hasClearMask && precomputedCoverage;
  const opaquePaint = paintAlphaScalar === 1;
  const needShadowCheck = shadowData !== undefined && (hasOverdraw || hasShadow);
  const shadowU32 =
    needShadowCheck && shadowData
      ? new Uint32Array(shadowData.buffer, shadowData.byteOffset, shadowData.length)
      : undefined;

  const hlData = useSdf ? getMapScratch(width * height * 4) : undefined;

  let hasConstInk = previous?.hasConstInk ?? false;
  let refInkR = previous?.refInkR ?? 0;
  let refInkG = previous?.refInkG ?? 0;
  let refInkB = previous?.refInkB ?? 0;
  let refInkA = previous?.refInkA ?? 0;

  let needsLayerShader = false;
  let needsHlShader = false;
  let needsFieldShader = false;
  let needsBgShader = false;
  let needsShadowShader = false;
  let anyFallback = false;

  const runs: Array<TileRun> = [];
  const lastByColumn: Array<TileRun | undefined> = [];

  for (let ty = top / TileSize; ty < rows; ty++) {
    const y0 = ty * TileSize;
    const y1 = Math.min(end, y0 + TileSize);
    let runStart = -1;
    let runKind = 0;

    for (let tx = 0; tx < cols; tx++) {
      const x0 = tx * TileSize;
      const x1 = Math.min(width, x0 + TileSize);

      let hasActive = false;
      let anySdfCandidate = false;
      let allFullMask = canUseInterior;
      let allBeyondRefract = true;
      let anyLitCandidate = false;
      let tileHasShadow = false;
      let tileConstInk = canUseInterior && opaquePaint;

      // Stage 1: fast scan of the 8×8 tile to skip empty tiles and pure interior tiles without touching hlData/normals.
      for (let y = y0; y < y1; y++) {
        const layerRow = (rect.y0 + y) * size + rect.x0;
        const sdfRow = (sdfDy + y) * sdfW + sdfDx;

        for (let x = x0; x < x1; x++) {
          const li = (layerRow + x) * 4;
          const la = layerData[li + 3] ?? 0;
          if (la > 0) {
            hasActive = true;
          }

          if (tileConstInk) {
            const lr = layerData[li] ?? 0;
            const lg = layerData[li + 1] ?? 0;
            const lb = layerData[li + 2] ?? 0;
            if (!hasConstInk) {
              if (useSdf && dist && (dist[sdfRow + x] ?? 0) >= 5) {
                refInkR = lr;
                refInkG = lg;
                refInkB = lb;
                refInkA = la;
                hasConstInk = true;
              } else {
                tileConstInk = false;
              }
            } else if (lr !== refInkR || lg !== refInkG || lb !== refInkB || la !== refInkA) {
              tileConstInk = false;
            }
          }

          if (shadowU32 && !tileHasShadow) {
            if (shadowBlack) {
              if (((shadowU32[li + 3] ?? 0) & FloatAbsMask) !== 0) {
                tileHasShadow = true;
              }
            } else if (
              (((shadowU32[li] ?? 0) | (shadowU32[li + 1] ?? 0) | (shadowU32[li + 2] ?? 0) | (shadowU32[li + 3] ?? 0)) &
                FloatAbsMask) !==
              0
            ) {
              tileHasShadow = true;
            }
          }

          if (useSdf && dist) {
            const d = dist[sdfRow + x] ?? 0;
            if (d > -5) {
              anySdfCandidate = true;
              if (d < 5) {
                allFullMask = false;
              }
            } else {
              allFullMask = false;
              if (outset && d >= minD) {
                anySdfCandidate = true;
              }
            }
            if (allBeyondRefract && refractCutoff > 0 && d < refractCutoff) {
              allBeyondRefract = false;
            }
            if (lit && !anyLitCandidate && d >= minD && d <= maxD) {
              anyLitCandidate = true;
            }
          }
        }
      }

      let kind: number;
      if (!hasActive && !anySdfCandidate) {
        kind = GlassKind.Empty;
      } else {
        const blurSafe =
          hasBlur &&
          blurredData !== undefined &&
          isBlurTileOpaque(blurredData, bGridW, bGridH, blurDx, blurDy, blurScale, x0, y0, x1, y1);
        const interiorEligible = allFullMask && allBeyondRefract && (!hasBlur || blurSafe);

        if (interiorEligible && !anyLitCandidate) {
          // Pure deep interior: never touches hlData, coverage, or normals!
          const tileNeedsSh = tileHasShadow && (hasOverdraw || (!hasBlur && hasShadow));
          if (tileConstInk && !tileNeedsSh) {
            kind = GlassKind.IntConstNoShadow;
          } else if (tileConstInk && shadowBlack) {
            kind = GlassKind.IntConstBlackShadow;
            needsShadowShader = true;
          } else {
            kind = GlassKind.IntGeneral;
            needsLayerShader = true;
            if (tileNeedsSh) {
              needsShadowShader = true;
            }
          }
          if (!hasBlur) {
            needsBgShader = true;
          }
        } else {
          // Stage 2: edge / highlight / fallback tile — compute exact highlights & mask into hlData.
          let tileHasDark = false;
          let tileHasShort = false;
          let tileHasLong = false;

          if (useSdf && dist && normalX && normalY && coverage && hlData) {
            for (let y = y0; y < y1; y++) {
              const layerRow = (rect.y0 + y) * size + rect.x0;
              const sdfRow = (sdfDy + y) * sdfW + sdfDx;
              const hlRow = (y - top) * width;

              for (let x = x0; x < x1; x++) {
                const si = sdfRow + x;
                const d = dist[si] ?? 0;
                const cov = coverage[si] ?? 0;
                const pa = paintArr ? (paintArr[layerRow + x] ?? 1) : paintAlphaScalar;
                const mask = cov * pa;
                if (mask > 0) {
                  hasActive = true;
                }

                let aDark = 0;
                let aShort = 0;
                let aLong = 0;
                if (lit && d >= minD && d <= maxD) {
                  const nx = normalX[si] ?? 0;
                  const ny = normalY[si] ?? 0;
                  const manhattan = Math.abs(nx) + Math.abs(ny);
                  const invAa = f32(1 / f32(f32(0.833) * Math.max(f32(manhattan), 1)));
                  const keyDot =
                    hasShortLights || hasLongLights ? f32(f32(keyShort.dirX * nx) + f32(keyShort.dirY * ny)) : 0;

                  if (d <= shortMaxD) {
                    if (hasDarkLights) {
                      const dDark = f32(d - darkSlot.inset);
                      const bDark = lightBand(darkSlot.height, dDark, invAa);
                      if (bDark > 0) {
                        const darkDot = Math.abs(f32(f32(darkSlot.dirX * nx) + f32(darkSlot.dirY * ny)));
                        aDark = evalHighlightSlot(darkSlot, dDark, darkDot, bDark);
                        if (outset) {
                          aDark *= pa;
                        }
                        if (aDark > 0) {
                          tileHasDark = true;
                          if (outset) {
                            hasActive = true;
                          }
                        }
                      }
                    }
                    if (hasShortLights) {
                      const bShort = lightBand(keyShort.height, d, invAa);
                      if (bShort > 0) {
                        aShort =
                          keyDot > 0
                            ? evalHighlightSlot(keyShort, d, keyDot, bShort)
                            : evalHighlightSlot(fillShort, d, -keyDot, bShort);
                        if (aShort > 0) {
                          tileHasShort = true;
                        }
                      }
                    }
                  }

                  if (hasLongLights) {
                    const bLong = lightBand(keyLong.height, d, invAa);
                    if (bLong > 0) {
                      aLong =
                        keyDot > 0
                          ? evalHighlightSlot(keyLong, d, keyDot, bLong)
                          : evalHighlightSlot(fillLong, d, -keyDot, bLong);
                      if (aLong > 0) {
                        tileHasLong = true;
                      }
                    }
                  }
                }

                const ho = (hlRow + x) * 4;
                hlData[ho] = aDark;
                hlData[ho + 1] = aShort;
                hlData[ho + 2] = aLong;
                hlData[ho + 3] = mask;
              }
            }
          }

          if (!hasActive) {
            kind = GlassKind.Empty;
          } else if (interiorEligible && !tileHasDark && !tileHasShort && !tileHasLong) {
            const tileNeedsSh = tileHasShadow && (hasOverdraw || (!hasBlur && hasShadow));
            if (tileConstInk && !tileNeedsSh) {
              kind = GlassKind.IntConstNoShadow;
            } else if (tileConstInk && shadowBlack) {
              kind = GlassKind.IntConstBlackShadow;
              needsShadowShader = true;
            } else {
              kind = GlassKind.IntGeneral;
              needsLayerShader = true;
              if (tileNeedsSh) {
                needsShadowShader = true;
              }
            }
            if (!hasBlur) {
              needsBgShader = true;
            }
          } else if (interiorEligible && tileHasLong && !tileHasDark && !tileHasShort) {
            const tileNeedsSh = tileHasShadow && (hasOverdraw || (!hasBlur && hasShadow));
            needsHlShader = true;
            if (tileConstInk && !tileNeedsSh) {
              kind = GlassKind.IntConstLongNoShadow;
            } else if (tileConstInk && shadowBlack) {
              kind = GlassKind.IntConstLongBlackShadow;
              needsShadowShader = true;
            } else {
              kind = GlassKind.IntGeneralLong;
              needsLayerShader = true;
              if (tileNeedsSh) {
                needsShadowShader = true;
              }
            }
            if (!hasBlur) {
              needsBgShader = true;
            }
          } else {
            needsLayerShader = true;
            if (useSdf) {
              needsHlShader = true;
            }
            const isFallback = !blurSafe;
            if (isFallback) {
              anyFallback = true;
              needsBgShader = true;
              if (useSdf && refract) {
                needsFieldShader = true;
              }
            } else if (transparent || (outset && tileHasDark)) {
              needsBgShader = true;
            }
            const edgeNeedsSh =
              tileHasShadow && (hasOverdraw || (hasShadow && (isFallback || (outset && tileHasDark))));
            if (edgeNeedsSh) {
              needsShadowShader = true;
            }

            let baseKind: number;
            if (blurSafe) {
              if (tileHasDark) {
                baseKind = tileHasShort || tileHasLong ? GlassKind.EdgeBlurAll : GlassKind.EdgeBlurDarkOnly;
              } else {
                baseKind = tileHasShort || tileHasLong ? GlassKind.EdgeBlurBrightOnly : GlassKind.EdgeBlurUnlit;
              }
            } else if (tileHasDark) {
              baseKind = tileHasShort || tileHasLong ? GlassKind.EdgeFallbackAll : GlassKind.EdgeFallbackDarkOnly;
            } else {
              baseKind = tileHasShort || tileHasLong ? GlassKind.EdgeFallbackBrightOnly : GlassKind.EdgeFallbackUnlit;
            }
            kind = edgeNeedsSh ? baseKind : baseKind + GlassKind.EdgeNoShadowOffset;
          }
        }
      }

      if (kind !== runKind) {
        if (runKind !== GlassKind.Empty) {
          appendRun(runs, lastByColumn, runStart, y0, x0, y1, runKind);
        }
        runStart = tx;
        runKind = kind;
      }
    }
    if (runKind !== GlassKind.Empty) {
      appendRun(runs, lastByColumn, runStart, y0, width, y1, runKind);
    }
  }

  return {
    runs,
    hlData,
    refInkR,
    refInkG,
    refInkB,
    refInkA,
    hasConstInk,
    needsLayerShader,
    needsHlShader,
    needsFieldShader,
    needsBgShader,
    needsShadowShader,
    anyFallback,
  };
}

// Keep the destination and each directly sampled texture near 1 MiB, even
// when an export is several thousand pixels across. Align the bands to tile
// boundaries and keep the first ink sample consistent across bands.
const BandPixels = 256 * 256;

function renderGlassPass(input: GlassPassInput) {
  const { rect, output, size } = input;
  const width = rect.x1 - rect.x0;
  const height = rect.y1 - rect.y0;
  let plan: GlassTilePlan | undefined;
  let fieldShader: Shader | undefined;
  const inPlace = output.data === input.layerData;
  if (inPlace) {
    output.data.fill(0, 0, rect.y0 * size * 4);
    output.data.fill(0, rect.y1 * size * 4);
  }
  const rows = Math.max(TileSize, Math.floor(BandPixels / width / TileSize) * TileSize);
  try {
    for (let y = 0; y < height; y += rows) {
      const end = Math.min(y + rows, height);
      plan = prepareGlassTiles(input, y, end, plan);
      const band = { ...rect, y0: rect.y0 + y, y1: rect.y0 + end };
      if (plan.runs.length === 0) {
        if (inPlace) {
          output.data.fill(0, band.y0 * size * 4, band.y1 * size * 4);
        }
        continue;
      }
      if (plan.needsFieldShader && input.field && input.coverage) {
        fieldShader ??= buildFieldShader(input.ck, input.field, input.coverage, input.sdfRect);
      }
      renderGlassBand(input, plan, band, fieldShader);
    }
  } finally {
    fieldShader?.delete();
  }
}

function renderGlassBand(input: GlassPassInput, plan: GlassTilePlan, band: PixelRect, fieldShader: Shader | undefined) {
  const { ck, rect, sdfRect, output, size } = input;
  const width = rect.x1 - rect.x0;
  const height = rect.y1 - rect.y0;
  const bandHeight = band.y1 - band.y0;
  const top = band.y0 - rect.y0;
  const matrix = top === 0 ? undefined : [1, 0, 0, 0, 1, top, 0, 0, 1];

  const presentKinds = new Uint8Array(GlassKindCount);
  for (const r of plan.runs) {
    presentKinds[r.kind] = 1;
  }

  const invFrameH = 1 / Math.max(input.frameH, size * Epsilon);
  const frameYOffset = rect.y0 - input.frameY;
  const directInBounds =
    rect.x0 + 0.5 >= input.bgClampLo &&
    rect.x1 - 0.5 <= input.bgClampHi &&
    rect.y0 + 0.5 >= input.bgClampLo &&
    rect.y1 - 0.5 <= input.bgClampHi;

  withScratchSurface(ck, width, bandHeight, (canvas, flushAndRead) => {
    canvas.translate(0, -top);
    const resources: Array<{ delete(): void }> = [];
    const trackRes = <T extends { delete(): void }>(res: T): T => {
      resources.push(res);
      return res;
    };

    try {
      let bgImg: Image | undefined;
      let bgRect: PixelRect = input.existingBgRect ?? { x0: 0, y0: 0, x1: size, y1: size };
      if (plan.needsBgShader && !input.existingBgRect && !plan.needsFieldShader && directInBounds) {
        bgRect = band;
        bgImg = trackRes(makeCroppedImage(ck, input.backgroundData, size, band));
      } else if (plan.needsBgShader) {
        const targetBgRect = computeGlassBgRect(rect, size, input.refract, input.strength, input.spread);
        const entry = input.ensureBgImage(targetBgRect);
        bgImg = entry.img;
        bgRect = entry.rect;
      }

      const bgDeltaX = rect.x0 - bgRect.x0;
      const bgDeltaY = rect.y0 - bgRect.y0;
      const directLoX = input.bgClampLo - bgRect.x0;
      const directLoY = input.bgClampLo - bgRect.y0;
      const directHiX = input.bgClampHi - bgRect.x0;
      const directHiY = input.bgClampHi - bgRect.y0;
      const rayLoX = input.rayClampLoX - bgRect.x0;
      const rayLoY = input.rayClampLoY - bgRect.y0;
      const rayHiX = input.rayClampHiX - bgRect.x0;
      const rayHiY = input.rayClampHiY - bgRect.y0;

      const bgDirectShader =
        bgImg && directInBounds
          ? trackRes(
              bgImg.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None, [
                1,
                0,
                -bgDeltaX,
                0,
                1,
                -bgDeltaY,
                0,
                0,
                1,
              ]),
            )
          : undefined;

      const bgUnshiftedShader =
        bgImg && (!directInBounds || plan.needsFieldShader)
          ? trackRes(
              bgImg.makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Linear, ck.MipmapMode.None),
            )
          : undefined;

      const shadowImg =
        plan.needsShadowShader && input.shadowData
          ? (input.existingShadow ?? trackRes(makeCroppedImage(ck, input.shadowData, size, band)))
          : undefined;
      const shadowRect = input.existingShadow ? input.shadowRect : band;
      const shadowDeltaX = rect.x0 - shadowRect.x0;
      const shadowDeltaY = rect.y0 - shadowRect.y0;
      const shadowGlassShader = shadowImg
        ? trackRes(
            shadowImg.makeShaderOptions(
              ck.TileMode.Clamp,
              ck.TileMode.Clamp,
              ck.FilterMode.Nearest,
              ck.MipmapMode.None,
              shadowDeltaX === 0 && shadowDeltaY === 0
                ? undefined
                : [1, 0, -shadowDeltaX, 0, 1, -shadowDeltaY, 0, 0, 1],
            ),
          )
        : undefined;

      const layerShader = plan.needsLayerShader
        ? trackRes(croppedImageShader(ck, input.layerData, size, band, matrix))
        : undefined;

      const hlShader =
        plan.needsHlShader && plan.hlData
          ? trackRes(makeImageShader(ck, plan.hlData, width, bandHeight, false, matrix))
          : undefined;

      const needConstInkAny =
        presentKinds[GlassKind.IntConstNoShadow] === 1 ||
        presentKinds[GlassKind.IntConstBlackShadow] === 1 ||
        presentKinds[GlassKind.IntConstLongNoShadow] === 1 ||
        presentKinds[GlassKind.IntConstLongBlackShadow] === 1;

      let rowLutShader: Shader | undefined;
      let fadeLutShader: Shader | undefined;
      let constLutVal: readonly [number, number, number, number] = [0, 0, 0, 1];
      if (input.hasTranslucency) {
        const needRowLut = needConstInkAny && plan.hasConstInk;
        const needFadeLut = plan.needsLayerShader;
        const rowLut = needRowLut ? new Float32Array(height * 4) : undefined;
        const fadeLut = needFadeLut ? new Float32Array(height * 4) : undefined;
        const frost = input.hasFrost ? input.frost : 0;
        const invFrost = 1 - frost;
        const tr = input.tint[0] * frost;
        const tg = input.tint[1] * frost;
        const tb = input.tint[2] * frost;
        for (let y = 0; y < height; y++) {
          const yn = clamp01(f32(f32(y + 0.5 + f32(frameYOffset)) * f32(invFrameH)));
          const t = clamp01(f32(1 - f32(f32(input.translucency) * yn)));
          const fade = f32(f32(t * t) * f32(3 - 2 * t));
          const o = y * 4;
          if (fadeLut) {
            fadeLut[o] = fade;
          }
          if (rowLut) {
            const content = f32(plan.refInkA * fade);
            const rem = 1 - content;
            rowLut[o] = plan.refInkR * fade + tr * rem;
            rowLut[o + 1] = plan.refInkG * fade + tg * rem;
            rowLut[o + 2] = plan.refInkB * fade + tb * rem;
            rowLut[o + 3] = invFrost * rem;
          }
        }
        if (rowLut) {
          rowLutShader = trackRes(makeImageShader(ck, rowLut, 1, height, false));
        }
        if (fadeLut) {
          fadeLutShader = trackRes(makeImageShader(ck, fadeLut, 1, height, false));
        }
      } else if (needConstInkAny && plan.hasConstInk) {
        const frost = input.hasFrost ? input.frost : 0;
        const rem = 1 - plan.refInkA;
        constLutVal = [
          plan.refInkR + input.tint[0] * frost * rem,
          plan.refInkG + input.tint[1] * frost * rem,
          plan.refInkB + input.tint[2] * frost * rem,
          (1 - frost) * rem,
        ];
      }

      const paints: Array<Paint | undefined> = Array.from({ length: GlassKindCount });
      const interiorShadow = !input.hasBlur && input.hasShadow;
      const opaquePaint = input.paintAlphaScalar === 1;
      const layerShadowMode: ShadowMode = !plan.needsShadowShader ? 'none' : input.shadowBlack ? 'black' : 'rgba';

      const buildInteriorPaint = (constInk: boolean, shadowMode: ShadowMode, longLight: boolean) => {
        const v: GlassInteriorVariant = {
          useBlur: input.hasBlur,
          directInBounds,
          constInk,
          shadowMode,
          hasShadow: interiorShadow,
          hasOverdraw: input.hasOverdraw,
          hasFrost: input.hasFrost,
          hasTranslucency: input.hasTranslucency,
          opaquePaint: constInk ? true : opaquePaint,
          longLight,
        };
        const needsSh = shadowMode !== 'none' && (interiorShadow || input.hasOverdraw);
        const ch: Array<Shader> = [];
        const u: Array<number> = [];

        if (constInk) {
          if (input.hasTranslucency && rowLutShader) {
            ch.push(rowLutShader);
          } else {
            u.push(constLutVal[0], constLutVal[1], constLutVal[2], constLutVal[3]);
          }
        } else if (layerShader) {
          ch.push(layerShader);
          if (!opaquePaint) {
            u.push(input.paintAlphaScalar);
          }
        }

        if (input.hasBlur && input.blurredShader) {
          ch.push(input.blurredShader);
        } else {
          const bgSh = directInBounds ? bgDirectShader : bgUnshiftedShader;
          if (bgSh) {
            ch.push(bgSh);
          }
          if (!directInBounds) {
            u.push(bgDeltaX, bgDeltaY, directLoX, directLoY, directHiX, directHiY);
          }
        }

        if (needsSh && shadowGlassShader) {
          ch.push(shadowGlassShader);
        }
        if (longLight && hlShader) {
          ch.push(hlShader);
        }
        if (!constInk && input.hasTranslucency && fadeLutShader) {
          ch.push(fadeLutShader);
        }

        if (interiorShadow && needsSh) {
          u.push(input.shadowAlpha);
        }
        if (input.hasOverdraw && needsSh) {
          u.push(constInk ? input.overdrawAlpha * plan.refInkA : input.overdrawAlpha);
        }
        if (!constInk && input.hasFrost) {
          u.push(input.tint[0], input.tint[1], input.tint[2], input.frost);
        }

        return createRuntimePaint(ck, getGlassInteriorKey(v), () => buildGlassInteriorShader(v), u, ch, resources);
      };

      if (presentKinds[GlassKind.IntConstNoShadow] === 1) {
        paints[GlassKind.IntConstNoShadow] = buildInteriorPaint(true, 'none', false);
      }
      if (presentKinds[GlassKind.IntConstBlackShadow] === 1) {
        paints[GlassKind.IntConstBlackShadow] = buildInteriorPaint(true, 'black', false);
      }
      if (presentKinds[GlassKind.IntGeneral] === 1) {
        paints[GlassKind.IntGeneral] = buildInteriorPaint(false, layerShadowMode, false);
      }
      if (presentKinds[GlassKind.IntConstLongNoShadow] === 1) {
        paints[GlassKind.IntConstLongNoShadow] = buildInteriorPaint(true, 'none', true);
      }
      if (presentKinds[GlassKind.IntConstLongBlackShadow] === 1) {
        paints[GlassKind.IntConstLongBlackShadow] = buildInteriorPaint(true, 'black', true);
      }
      if (presentKinds[GlassKind.IntGeneralLong] === 1) {
        paints[GlassKind.IntGeneralLong] = buildInteriorPaint(false, layerShadowMode, true);
      }

      const buildGeneralPaint = (
        blurOpaque: boolean,
        hasDark: boolean,
        hasShort: boolean,
        hasLong: boolean,
        shadowMode: ShadowMode,
      ) => {
        const v: GlassGeneralVariant = {
          useField: input.useSdf,
          useBlur: input.hasBlur,
          blurOpaque,
          directInBounds,
          refract: input.refract,
          spread: input.hasSpread,
          transparent: input.transparent,
          clearMask: input.hasClearMask,
          shadowMode,
          hasShadow: input.hasShadow,
          hasOverdraw: input.hasOverdraw,
          hasFrost: input.hasFrost,
          hasTranslucency: input.hasTranslucency,
          outset: input.outset && hasDark,
          hasDark,
          hasShort,
          hasLong,
        };
        const needsFallbackBg = !input.hasBlur || !blurOpaque;
        const needsRefract = input.useSdf && input.refract && needsFallbackBg;
        const needsOutset = v.outset;
        const needsBg = needsFallbackBg || input.transparent || needsOutset;
        const useDirectBgMatrix = needsBg && directInBounds && !needsRefract;
        const needsMultiplier = input.hasShadow && shadowMode !== 'none' && (needsFallbackBg || needsOutset);
        const needsShadow = shadowMode !== 'none' && (needsMultiplier || input.hasOverdraw);

        const ch: Array<Shader> = [];
        if (needsBg) {
          const bgSh = useDirectBgMatrix ? bgDirectShader : bgUnshiftedShader;
          if (bgSh) {
            ch.push(bgSh);
          }
        }
        if (needsShadow && shadowGlassShader) {
          ch.push(shadowGlassShader);
        }
        if (input.useSdf && hlShader) {
          ch.push(hlShader);
        }
        if (needsRefract && fieldShader) {
          ch.push(fieldShader);
        }
        if (layerShader) {
          ch.push(layerShader);
        }
        if (input.hasBlur && input.blurredShader) {
          ch.push(input.blurredShader);
        }
        if (input.hasTranslucency && fadeLutShader) {
          ch.push(fadeLutShader);
        }

        const u: Array<number> = [];
        if (needsBg && !useDirectBgMatrix) {
          u.push(bgDeltaX, bgDeltaY, directLoX, directLoY, directHiX, directHiY);
        }
        if (needsRefract) {
          u.push(rect.x0 - sdfRect.x0, rect.y0 - sdfRect.y0);
        }
        if (needsMultiplier) {
          u.push(input.shadowAlpha);
        }
        if (input.hasOverdraw && needsShadow) {
          u.push(input.overdrawAlpha);
        }
        if (needsRefract) {
          u.push(
            rayLoX,
            rayLoY,
            rayHiX,
            rayHiY,
            input.strength,
            input.heightPx,
            1 / input.heightPx,
            input.saturationPx,
          );
          if (input.hasSpread) {
            u.push(input.spread);
          }
        }
        if (input.hasFrost) {
          u.push(input.tint[0], input.tint[1], input.tint[2], input.frost);
        }
        if (input.hasClearMask) {
          u.push(input.clearMaskValue);
        }
        return createRuntimePaint(ck, getGlassGeneralKey(v), () => buildGlassGeneralShader(v), u, ch, resources);
      };

      const hlS = input.packedLights.hasShortLights;
      const hlL = input.packedLights.hasLongLights;
      const edgeSpecs: ReadonlyArray<readonly [number, boolean, boolean, boolean, boolean]> = [
        [GlassKind.EdgeBlurBrightOnly, true, false, hlS, hlL],
        [GlassKind.EdgeBlurDarkOnly, true, true, false, false],
        [GlassKind.EdgeBlurAll, true, true, hlS, hlL],
        [GlassKind.EdgeBlurUnlit, true, false, false, false],
        [GlassKind.EdgeFallbackBrightOnly, false, false, hlS, hlL],
        [GlassKind.EdgeFallbackDarkOnly, false, true, false, false],
        [GlassKind.EdgeFallbackAll, false, true, hlS, hlL],
        [GlassKind.EdgeFallbackUnlit, false, false, false, false],
      ];
      for (const [baseKind, blurOpaque, hasDark, hasShort, hasLong] of edgeSpecs) {
        if (presentKinds[baseKind] === 1) {
          paints[baseKind] = buildGeneralPaint(blurOpaque, hasDark, hasShort, hasLong, layerShadowMode);
        }
        const noShKind = baseKind + GlassKind.EdgeNoShadowOffset;
        if (presentKinds[noShKind] === 1) {
          paints[noShKind] = buildGeneralPaint(blurOpaque, hasDark, hasShort, hasLong, 'none');
        }
      }

      drawRuns(canvas, plan.runs, paints);
      const rendered = flushAndRead();
      if (width === size) {
        output.data.set(rendered, band.y0 * size * 4);
      } else {
        const inPlace = output.data === input.layerData;
        for (let y = 0; y < bandHeight; y++) {
          const row = (band.y0 + y) * size * 4;
          if (inPlace) {
            output.data.fill(0, row, row + rect.x0 * 4);
            output.data.fill(0, row + rect.x1 * 4, row + size * 4);
          }
          const start = y * width * 4;
          output.data.set(rendered.subarray(start, start + width * 4), row + rect.x0 * 4);
        }
      }
    } finally {
      for (let i = resources.length - 1; i >= 0; i--) {
        resources[i]?.delete();
      }
    }
  });
}

function computeGlassBgRect(
  rect: PixelRect,
  size: number,
  refract: boolean,
  strength: number,
  spread: number,
): PixelRect {
  const maxDisp = refract ? Math.abs(strength) * (1 + spread) + 0.5 : 0;
  const loClamp = size * 0.001;
  const hiClamp = size * 0.999;
  const x0 = Math.max(0, Math.min(Math.floor(rect.x0 - maxDisp) - 1, Math.floor(hiClamp) - 1));
  const y0 = Math.max(0, Math.min(Math.floor(rect.y0 - maxDisp) - 1, Math.floor(hiClamp) - 1));
  const x1 = Math.min(size, Math.max(Math.ceil(rect.x1 + maxDisp) + 1, Math.ceil(loClamp) + 1));
  const y1 = Math.min(size, Math.max(Math.ceil(rect.y1 + maxDisp) + 1, Math.ceil(loClamp) + 1));
  if ((x1 - x0) * (y1 - y0) >= size * size * FullCropRatio) {
    return { x0: 0, y0: 0, x1: size, y1: size };
  }
  return { x0, y0, x1, y1 };
}

function isBlurTileOpaque(
  blurred: Float32Array,
  bGridW: number,
  bGridH: number,
  blurDx: number,
  blurDy: number,
  blurScale: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  const gx0 = Math.max(0, Math.floor((blurDx + x0 + 0.5) / blurScale - 0.5));
  const gx1 = Math.min(bGridW - 1, Math.floor((blurDx + x1 - 0.5) / blurScale - 0.5) + 1);
  const gy0 = Math.max(0, Math.floor((blurDy + y0 + 0.5) / blurScale - 0.5));
  const gy1 = Math.min(bGridH - 1, Math.floor((blurDy + y1 - 0.5) / blurScale - 0.5) + 1);
  for (let gy = gy0; gy <= gy1; gy++) {
    const row = gy * bGridW;
    for (let gx = gx0; gx <= gx1; gx++) {
      if ((blurred[(row + gx) * 4 + 3] ?? 0) <= Epsilon) {
        return false;
      }
    }
  }
  return true;
}

// Runs never overlap within one tile row. Only the latest run starting in
// this column can extend into the current row, even across many rows.
function appendRun(
  runs: Array<TileRun>,
  lastByColumn: Array<TileRun | undefined>,
  column: number,
  y0: number,
  x1: number,
  y1: number,
  kind: number,
) {
  const last = lastByColumn[column];
  if (last && last.y1 === y0 && last.x1 === x1 && last.kind === kind) {
    last.y1 = y1;
    return;
  }
  const run = { x0: column * TileSize, y0, x1, y1, kind };
  lastByColumn[column] = run;
  runs.push(run);
}

function drawRuns(canvas: Canvas, runs: ReadonlyArray<TileRun>, paints: ReadonlyArray<Paint | undefined>) {
  const bounds = new Float32Array(4);
  for (const run of runs) {
    const paint = paints[run.kind];
    if (paint) {
      bounds[0] = run.x0;
      bounds[1] = run.y0;
      bounds[2] = run.x1;
      bounds[3] = run.y1;
      canvas.drawRect(bounds, paint);
    }
  }
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function makeHighlightSlot(highlights: Float64Array, index: number): HighlightSlot {
  const o = index * HighlightStride;
  const height = highlights[o] ?? 1;
  const inset = highlights[o + 1] ?? 0;
  const cosSpread = highlights[o + 2] ?? 0;
  const biasTerm = highlights[o + 3] ?? 0;
  const curvature = highlights[o + 4] ?? 0;
  const dirX = highlights[o + 5] ?? 0;
  const dirY = highlights[o + 6] ?? 0;
  const opacity = highlights[o + 7] ?? 0;
  const t = clamp01((height - 1) * 0.5);
  const curve = t * t * (3 - 2 * t) * curvature;
  const invSpread = 1 / Math.max(1 - cosSpread, MinBiasDenom);
  return {
    height: f32(height),
    invHeight: f32(1 / height),
    cosSpread: f32(cosSpread),
    invSpread: f32(invSpread),
    curve: f32(curve),
    dirX: f32(dirX),
    dirY: f32(dirY),
    opacity: f32(opacity),
    inset: f32(inset),
    biasTerm: f32(biasTerm),
  };
}

function packActiveHighlights(highlights: Float64Array): PackedHighlights {
  const dark = makeHighlightSlot(highlights, 4);
  const keyShort = makeHighlightSlot(highlights, 0);
  const keyLong = makeHighlightSlot(highlights, 1);
  const fillShort = makeHighlightSlot(highlights, 2);
  const fillLong = makeHighlightSlot(highlights, 3);

  let minD = Number.POSITIVE_INFINITY;
  let maxD = Number.NEGATIVE_INFINITY;
  let shortMaxD = Number.NEGATIVE_INFINITY;

  for (let index = 0; index < GlyphHighlights.length; index++) {
    const o = index * HighlightStride;
    const height = highlights[o] ?? 1;
    const inset = highlights[o + 1] ?? 0;
    const opacity = highlights[o + 7] ?? 0;
    if (opacity > 0) {
      if (inset - 1.5 < minD) {
        minD = inset - 1.5;
      }
      const upper = inset + height + 1.5;
      if (upper > maxD) {
        maxD = upper;
      }
      if (index === 4 || index === 5 || index === 0 || index === 2) {
        if (upper > shortMaxD) {
          shortMaxD = upper;
        }
      }
    }
  }

  const hasDarkLights =
    (highlights[4 * HighlightStride + 7] ?? 0) > 0 || (highlights[5 * HighlightStride + 7] ?? 0) > 0;
  const hasShortLights =
    (highlights[0 * HighlightStride + 7] ?? 0) > 0 || (highlights[2 * HighlightStride + 7] ?? 0) > 0;
  const hasLongLights =
    (highlights[1 * HighlightStride + 7] ?? 0) > 0 || (highlights[3 * HighlightStride + 7] ?? 0) > 0;
  const lit = hasDarkLights || hasShortLights || hasLongLights;
  return {
    lit,
    hasDarkLights,
    hasShortLights,
    hasLongLights,
    minD,
    maxD,
    shortMaxD,
    dark,
    keyShort,
    keyLong,
    fillShort,
    fillLong,
  };
}

// ── Skia Helpers ──

function floatInfo(ck: CanvasKit, width: number, height: number) {
  return {
    width,
    height,
    colorType: ck.ColorType.RGBA_F32,
    alphaType: ck.AlphaType.Premul,
    colorSpace: ck.ColorSpace.SRGB,
  };
}

function makeImage(ck: CanvasKit, data: Float32Array, width: number, height: number): Image {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const image = ck.MakeImage(floatInfo(ck, width, height), bytes, width * 16);
  if (!image) {
    throw new Error('Cannot create Liquid Glass input image.');
  }
  return image;
}

function makeCroppedImage(ck: CanvasKit, data: Float32Array, fullWidth: number, rect: PixelRect): Image {
  const width = rect.x1 - rect.x0;
  const height = rect.y1 - rect.y0;
  if (rect.x0 === 0 && width === fullWidth) {
    const start = rect.y0 * fullWidth * 4;
    return makeImage(ck, data.subarray(start, start + height * fullWidth * 4), width, height);
  }
  const packed = getPackScratch(width * height * 4);
  const rowFloats = width * 4;
  for (let y = 0; y < height; y++) {
    const srcStart = ((rect.y0 + y) * fullWidth + rect.x0) * 4;
    packed.set(data.subarray(srcStart, srcStart + rowFloats), y * rowFloats);
  }
  return makeImage(ck, packed, width, height);
}

function makeImageShader(
  ck: CanvasKit,
  data: Float32Array,
  width: number,
  height: number,
  linear = false,
  localMatrix?: ReadonlyArray<number>,
): Shader {
  const image = makeImage(ck, data, width, height);
  try {
    return image.makeShaderOptions(
      ck.TileMode.Clamp,
      ck.TileMode.Clamp,
      linear ? ck.FilterMode.Linear : ck.FilterMode.Nearest,
      ck.MipmapMode.None,
      localMatrix ? [...localMatrix] : undefined,
    );
  } finally {
    image.delete();
  }
}

function croppedImageShader(
  ck: CanvasKit,
  data: Float32Array,
  fullWidth: number,
  rect: PixelRect,
  matrix: Array<number> | undefined,
): Shader {
  const image = makeCroppedImage(ck, data, fullWidth, rect);
  try {
    return image.makeShaderOptions(
      ck.TileMode.Clamp,
      ck.TileMode.Clamp,
      ck.FilterMode.Nearest,
      ck.MipmapMode.None,
      matrix,
    );
  } finally {
    image.delete();
  }
}

function buildFieldShader(ck: CanvasKit, field: SdfField, coverage: Float32Array, rect: PixelRect): Shader {
  const width = rect.x1 - rect.x0;
  const height = rect.y1 - rect.y0;
  const pixels = getPackScratch(width * height * 4);
  const dist = field.distance;
  const nx = field.normalX;
  const ny = field.normalY;
  const count = width * height;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    pixels[o] = dist[i] ?? 0;
    pixels[o + 1] = nx[i] ?? 0;
    pixels[o + 2] = ny[i] ?? 0;
    pixels[o + 3] = coverage[i] ?? 0;
  }
  return makeImageShader(ck, pixels, width, height, false);
}

function getRuntimeEffect(ck: CanvasKit, key: string, build: () => string): RuntimeEffect {
  let cache = EffectCache.get(ck);
  if (!cache) {
    cache = new Map();
    EffectCache.set(ck, cache);
  }
  const existing = cache.get(key);
  if (existing) {
    return existing;
  }
  let diagnostic = '';
  const effect = ck.RuntimeEffect.Make(build(), (message) => {
    diagnostic = message;
  });
  if (!effect) {
    throw new Error(`Cannot compile Liquid Glass shader: ${diagnostic}`);
  }
  if (cache.size >= MaxCachedEffects) {
    const oldest = cache.entries().next();
    if (!oldest.done) {
      oldest.value[1].delete();
      cache.delete(oldest.value[0]);
    }
  }
  cache.set(key, effect);
  return effect;
}

function createRuntimePaint(
  ck: CanvasKit,
  key: string,
  build: () => string,
  uniforms: Array<number>,
  children: Array<Shader>,
  resources: Array<{ delete(): void }>,
): Paint {
  const effect = getRuntimeEffect(ck, key, build);
  const shader = effect.makeShaderWithChildren(uniforms, children);
  if (!shader) {
    throw new Error('Cannot bind Liquid Glass shader inputs.');
  }
  resources.push(shader);
  const paint = new ck.Paint();
  resources.push(paint);
  paint.setAntiAlias(false);
  paint.setBlendMode(ck.BlendMode.Src);
  paint.setShader(shader);
  return paint;
}

function withScratchSurface<T>(
  ck: CanvasKit,
  width: number,
  height: number,
  drawFn: (
    canvas: ReturnType<NonNullable<ReturnType<CanvasKit['MakeRasterDirectSurface']>>['getCanvas']>,
    flushAndRead: () => TypedArray,
  ) => T,
): T {
  const neededFloats = width * height * 4;
  let pixels: MallocObj;
  let temporary = false;
  if (neededFloats <= MaxRetainedScratchFloats) {
    const cached = ScratchBuffers.get(ck);
    if (cached && cached.floats >= neededFloats) {
      pixels = cached.ptr;
    } else {
      if (cached) {
        ScratchBuffers.delete(ck);
        ck.Free(cached.ptr);
      }
      pixels = ck.Malloc(Float32Array, neededFloats);
      ScratchBuffers.set(ck, { ptr: pixels, floats: neededFloats });
    }
  } else {
    pixels = ck.Malloc(Float32Array, neededFloats);
    temporary = true;
  }

  const target = ck.MakeRasterDirectSurface(floatInfo(ck, width, height), pixels, width * 16);
  if (!target) {
    if (temporary) {
      ck.Free(pixels);
    }
    throw new Error('Cannot allocate Liquid Glass surface.');
  }
  try {
    // Clear gaps between the disjoint runs so readback can copy the blur
    // plane in one operation and the cropped output in whole rows.
    pixels.toTypedArray().fill(0, 0, neededFloats);
    return drawFn(target.getCanvas(), () => {
      target.flush();
      return pixels.toTypedArray().subarray(0, neededFloats);
    });
  } finally {
    target.delete();
    if (temporary) {
      ck.Free(pixels);
    }
  }
}

// ── Bounds & SDF ──

function findAlphaBounds(data: Float32Array, size: number, within: PixelRect): PixelRect | null {
  const u32 = new Uint32Array(data.buffer, data.byteOffset, data.length);
  const x0 = within.x0;
  const x1 = within.x1;
  const rowSpan = (x1 - x0) * 4;
  let minY = -1;
  for (let y = within.y0; y < within.y1; y++) {
    let i = (y * size + x0) * 4 + 3;
    const end = i + rowSpan;
    const end4 = end - 12;
    for (; i < end4; i += 16) {
      if (
        ((u32[i] ?? 0) | (u32[i + 4] ?? 0) | (u32[i + 8] ?? 0) | (u32[i + 12] ?? 0)) !== 0 &&
        ((data[i] ?? 0) > 0 || (data[i + 4] ?? 0) > 0 || (data[i + 8] ?? 0) > 0 || (data[i + 12] ?? 0) > 0)
      ) {
        minY = y;
        break;
      }
    }
    if (minY >= 0) {
      break;
    }
    for (; i < end; i += 4) {
      if ((data[i] ?? 0) > 0) {
        minY = y;
        break;
      }
    }
    if (minY >= 0) {
      break;
    }
  }
  if (minY < 0) {
    return null;
  }
  let maxY = minY;
  for (let y = within.y1 - 1; y > minY; y--) {
    let i = (y * size + x0) * 4 + 3;
    const end = i + rowSpan;
    const end4 = end - 12;
    let found = false;
    for (; i < end4; i += 16) {
      if (
        ((u32[i] ?? 0) | (u32[i + 4] ?? 0) | (u32[i + 8] ?? 0) | (u32[i + 12] ?? 0)) !== 0 &&
        ((data[i] ?? 0) > 0 || (data[i + 4] ?? 0) > 0 || (data[i + 8] ?? 0) > 0 || (data[i + 12] ?? 0) > 0)
      ) {
        maxY = y;
        found = true;
        break;
      }
    }
    if (!found) {
      for (; i < end; i += 4) {
        if ((data[i] ?? 0) > 0) {
          maxY = y;
          found = true;
          break;
        }
      }
    }
    if (found) {
      break;
    }
  }
  let minX = x1;
  let maxX = x0 - 1;
  for (let y = minY; y <= maxY; y++) {
    const rowBase = y * size * 4 + 3;
    for (let x = x0; x < minX; x++) {
      if ((u32[rowBase + x * 4] ?? 0) !== 0 && (data[rowBase + x * 4] ?? 0) > 0) {
        minX = x;
        break;
      }
    }
    for (let x = x1 - 1; x > maxX; x--) {
      if ((u32[rowBase + x * 4] ?? 0) !== 0 && (data[rowBase + x * 4] ?? 0) > 0) {
        maxX = x;
        break;
      }
    }
  }
  return maxX < minX ? null : { x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 };
}

/** The glyph highlight table as shader uniforms: 8 values per highlight, in render pixels, y down. */
export function getHighlightUniforms(params: LiquidGlassParams, size: number): Float64Array {
  const uniforms = new Float64Array(GlyphHighlights.length * HighlightStride);
  const longitude = Math.PI / 2 - (params.lightAngle * Math.PI) / 180;
  for (const [index, highlight] of GlyphHighlights.entries()) {
    const outsetOpacity = highlight.dark && params.placement === 'outside' ? highlight.outsetOpacity : undefined;
    const outset = outsetOpacity !== undefined;
    const height = Math.max((highlight.distance * size) / 1024, highlight.minPx);
    const spread = (highlight.spreadDeg * Math.PI) / 180;
    const angle = longitude + highlight.angleFromKey;
    const gain = highlight.dark ? params.darkGain : highlight.angleFromKey === 0 ? params.keyGain : params.fillGain;
    const opacity =
      params.placement === 'off' ? 0 : (outsetOpacity ?? params.lightIntensity * highlight.opacity) * gain;
    const isFullCircle = spread > Math.PI || (Math.cos(spread) === -1 && highlight.bias === 1);
    uniforms.set(
      [
        height,
        outset ? -height : 0,
        isFullCircle ? -1000 : Math.cos(spread),
        1 / highlight.bias - 2,
        outset ? 0 : highlight.curvature,
        Math.sin(angle),
        -Math.cos(angle),
        opacity,
      ],
      index * HighlightStride,
    );
  }
  return uniforms;
}

function computeQuadCoverage(
  distance: Float32Array,
  width: number,
  height: number,
  recycled?: Float32Array,
): Float32Array {
  const coverage = recycled?.length === width * height ? recycled.fill(0) : new Float32Array(width * height);
  const maxX = width - 1;
  const maxY = height - 1;
  for (let y = 0; y < height; y++) {
    const ny = (y & 1) === 0 ? (y < maxY ? y + 1 : y) : y - 1;
    const row = y * width;
    const nRow = ny * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const d = distance[i] ?? 0;
      if (d >= 5) {
        coverage[i] = 1;
        continue;
      }
      if (d <= -5) {
        continue;
      }
      const nx = (x & 1) === 0 ? (x < maxX ? x + 1 : x) : x - 1;
      const cd = d < -4 ? -4 : d > 4 ? 4 : d;
      const dxv = distance[row + nx] ?? 0;
      const dyv = distance[nRow + x] ?? 0;
      const cdx = dxv < -4 ? -4 : dxv > 4 ? 4 : dxv;
      const cdy = dyv < -4 ? -4 : dyv > 4 ? 4 : dyv;
      const fw = Math.max(Math.abs(cdx - cd) + Math.abs(cdy - cd), Epsilon);
      const raw = cd / fw + 0.5;
      coverage[i] = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
    }
  }
  return coverage;
}

// Uncached fields live only for the synchronous glass pass. Give the next
// layer new views over the same four planes, even if its bounds differ.
let fieldScratch: WeakRef<Float32Array> | undefined;

function borrowField(width: number, height: number) {
  const area = width * height;
  if (area * 4 > MaxRetainedScratchFloats) {
    return undefined;
  }
  let pixels = fieldScratch?.deref();
  if (!pixels || pixels.length < area * 4) {
    pixels = new Float32Array(area * 4);
    fieldScratch = new WeakRef(pixels);
  }
  return {
    field: {
      width,
      height,
      distance: pixels.subarray(0, area),
      normalX: pixels.subarray(area, area * 2),
      normalY: pixels.subarray(area * 2, area * 3),
    },
    coverage: pixels.subarray(area * 3, area * 4),
  };
}

function getLayerField(
  layer: Surface,
  rect: PixelRect,
  reach: number,
  reuse: boolean,
  paintAlpha: LiquidGlassParams['paintAlpha'],
): CachedLayerField {
  const key = `${rect.x0}:${rect.y0}:${rect.x1}:${rect.y1}:${reach}`;
  if (reuse) {
    const known = LayerFields.get(layer);
    if (known?.key === key) {
      return known;
    }
  }
  const recycled = reuse ? detachedField?.deref() : borrowField(rect.x1 - rect.x0, rect.y1 - rect.y0);
  if (reuse && recycled) {
    detachedField = undefined;
  }
  const field = buildLayerFieldLocal(layer.data, layer.width, rect, reach, paintAlpha, recycled?.field);
  const coverage = computeQuadCoverage(field.distance, rect.x1 - rect.x0, rect.y1 - rect.y0, recycled?.coverage);
  const entry: CachedLayerField = { key, field, coverage };
  if (reuse) {
    LayerFields.set(layer, entry);
  }
  return entry;
}

/** Signed distance field built strictly on `rect` (`rw × rh` local grid) to avoid full-canvas allocations. */
function buildLayerFieldLocal(
  layerData: Float32Array,
  size: number,
  rect: PixelRect,
  reachPx: number,
  paintAlpha: LiquidGlassParams['paintAlpha'],
  recycled?: SdfField,
): SdfField {
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  const mask = getPackScratch(w * h);
  if (typeof paintAlpha === 'number') {
    const inv = paintAlpha > 0 ? 1 / paintAlpha : 0;
    for (let ly = 0; ly < h; ly++) {
      let src = ((rect.y0 + ly) * size + rect.x0) * 4 + 3;
      const dstRow = ly * w;
      for (let lx = 0; lx < w; lx++, src += 4) {
        mask[dstRow + lx] = (layerData[src] ?? 0) * inv;
      }
    }
  } else if (paintAlpha === undefined) {
    for (let ly = 0; ly < h; ly++) {
      let src = ((rect.y0 + ly) * size + rect.x0) * 4 + 3;
      const dstRow = ly * w;
      for (let lx = 0; lx < w; lx++, src += 4) {
        mask[dstRow + lx] = layerData[src] ?? 0;
      }
    }
  } else {
    for (let ly = 0; ly < h; ly++) {
      const srcRow = (rect.y0 + ly) * size + rect.x0;
      const dstRow = ly * w;
      for (let lx = 0; lx < w; lx++) {
        // The distance field follows the artwork's 50% coverage contour. Otherwise the
        // highlights disappear below half opacity or track an interior gradient stop.
        const opacity = paintAlpha[srcRow + lx] ?? 1;
        mask[dstRow + lx] = opacity > 0 ? (layerData[(srcRow + lx) * 4 + 3] ?? 0) / opacity : 0;
      }
    }
  }
  const localRect: PixelRect = { x0: 0, y0: 0, x1: w, y1: h };
  blurPlanes(mask, w, 1, Math.min(SdfSmoothing * size, SdfSmoothingMax), localRect);
  return buildSdfFieldRect(mask, w, h, localRect, reachPx, 1, recycled);
}
