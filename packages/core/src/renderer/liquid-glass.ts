// The Liquid Glass pass for one layer, on the CPU. Ported from Liquid Composer 2.1.0 (`src/engine/LiquidGlass.ts`
// and `shaders/liquidGlass.frag.glsl` with SDF_FIELD), MIT License, Copyright (c) 2026 Eddu
// (see THIRD_PARTY_NOTICES.md). All intermediate buffers are sized tightly to the layer's active pixel bounds.

import { DarklightVcm, GlyphHighlights, HighlightVcm, Material } from './glass-contract.ts';
import type { LiquidGlassParams, Vcm } from './glass-contract.ts';
import { blurPlanes, buildSdfFieldRect, createSurface, Luma } from './pixel-buffer.ts';
import type { PixelRect, SdfField, Surface } from './pixel-buffer.ts';

/** Highlight reach and margin around the layer frame, in 1/1024 of the icon. */
const SdfReach = 20;
/** Sigma of the blur that smooths the SDF seed mask, as a fraction of the icon size. */
const SdfSmoothing = 0.005;
const SdfSmoothingMax = 4.95;
/** Depth at which refraction saturates, as a fraction of the icon size. */
const RefractionSaturation = 0.2;
const CoverageClampPx = 4;
const Epsilon = 1e-4;
const MinDivisor = 1 / 1024;
const AntialiasWidth = 0.833;
const UvClamp = 0.001;
const DarkFrostTint0 = 0.08;
const DarkFrostTint1 = 0.08;
const DarkFrostTint2 = 0.12;
const HighlightStride = 8;
const FirstDarklight = 4;
const HighlightCount = GlyphHighlights.length;
/** Above this blur sigma, a half-resolution Gaussian pass is Nyquist-bandlimited and 4× faster. */
const HalfResBlurMinSigma = 6;
const HalfResBlurMinEdge = 64;

// Material sliders reuse the silhouette field while the placed layer and search bounds stay fixed.
const LayerFields = new WeakMap<Surface, { readonly key: string; readonly field: SdfField }>();

export interface LiquidGlassResult {
  readonly surface: Surface;
  /** Pixel bounds outside which `surface` is guaranteed transparent. */
  readonly rect: PixelRect;
}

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
  return renderLiquidGlassWithBounds(layer, background, shadow, params).surface;
}

/** Same as {@link renderLiquidGlass}, also returning the tight non-empty pixel rect for fast compositing. */
export function renderLiquidGlassWithBounds(
  layer: Surface,
  background: Surface,
  shadow: Surface | undefined,
  params: LiquidGlassParams,
  reuseField = false,
): LiquidGlassResult {
  const size = layer.width;
  const output = createSurface(size);
  const emptyRect: PixelRect = { x0: 0, y0: 0, x1: 0, y1: 0 };
  const highlights = getHighlightUniforms(params, size);
  let lit = false;
  let maxHighlightDist = Number.NEGATIVE_INFINITY;
  let minHighlightInset = Number.POSITIVE_INFINITY;
  for (let i = 0; i < HighlightCount; i++) {
    const base = i * HighlightStride;
    const opacity = highlights[base + 7] ?? 0;
    if (opacity > 0) {
      lit = true;
      const h = highlights[base] ?? 0;
      const inset = highlights[base + 1] ?? 0;
      if (inset + h > maxHighlightDist) {
        maxHighlightDist = inset + h;
      }
      if (inset < minHighlightInset) {
        minHighlightInset = inset;
      }
    }
  }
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
    return { surface: output, rect: emptyRect };
  }

  const layerData = layer.data;
  const inkRect = findAlphaBounds(layerData, size, frameRect);
  if (!inkRect) {
    return { surface: output, rect: emptyRect };
  }

  const heightPx = Math.max(1, params.refractionHeightPx);
  const saturationPx = RefractionSaturation * size;
  const reachPx = Math.max((SdfReach * size) / 1024, refract ? Math.min(heightPx, saturationPx) : 0) + 2;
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

  const sdfRect = hasBlur && refract ? blurRect : rect;
  const sdfW = sdfRect.x1 - sdfRect.x0;
  const field = useSdf ? getLayerField(layer, sdfRect, reachPx, reuseField, params.paintAlpha) : undefined;
  const blur01 = Math.min(1, params.blurRadiusPx / ((Material.blurMax * size) / 1024));
  const shadowAlpha = shadow ? params.shadowAlpha : 0;
  const overdrawAlpha = shadow ? params.overdrawAlpha : 0;
  const clearMask = params.clearMask ?? 0;
  const shadowData = shadow?.data;

  const geometry = getEdgeGeometryLocal(field, layerData, size, sdfRect, refract, heightPx, saturationPx, params);

  const bgData = background.data;
  const texel = 1 / size;
  const maxCoord = size - 1;
  const spread = params.aberration * 0.25;
  const minFrameU = Math.max(UvClamp, bx - texel);
  const maxFrameU = Math.min(1 - UvClamp, bx + bw + texel);
  const minFrameV = Math.max(UvClamp, by - texel);
  const maxFrameV = Math.min(1 - UvClamp, by + bh + texel);
  const bgTap = new Float64Array(params.transparent ? 4 : 3);

  const blurW = blurRect.x1 - blurRect.x0;
  const blurH = blurRect.y1 - blurRect.y0;
  const useHalfBlur =
    hasBlur && params.blurRadiusPx >= HalfResBlurMinSigma && blurW >= HalfResBlurMinEdge && blurH >= HalfResBlurMinEdge;
  const blurScale = useHalfBlur ? 2 : 1;
  const bGridW = Math.ceil(blurW / blurScale);
  const bGridH = Math.ceil(blurH / blurScale);
  const blurredData = hasBlur ? new Float32Array(bGridW * bGridH * 4) : undefined;

  if (blurredData) {
    const covData = geometry.coverage;
    const dxData = geometry.dispX;
    const dyData = geometry.dispY;
    for (let byIdx = 0; byIdx < bGridH; byIdx++) {
      const y = Math.min(blurRect.y1 - 1, blurRect.y0 + byIdx * blurScale);
      const v = (y + 0.5 * blurScale) * texel;
      const ry = v - by;
      if (ry < 0 || ry > bh) {
        continue;
      }
      const sdfRow = (y - sdfRect.y0) * sdfW;
      const canvasRow = y * size;
      const outRow = byIdx * bGridW;
      for (let bxIdx = 0; bxIdx < bGridW; bxIdx++) {
        const x = Math.min(blurRect.x1 - 1, blurRect.x0 + bxIdx * blurScale);
        const u = (x + 0.5 * blurScale) * texel;
        const rx = u - bx;
        if (rx < 0 || rx > bw) {
          continue;
        }
        const localIdx = sdfRow + (x - sdfRect.x0);
        const coverage = covData[localIdx] ?? 0;
        let baseAlpha = 1;
        let b0 = 0;
        let b1 = 0;
        let b2 = 0;
        if (refract) {
          baseAlpha = coverage > 0 ? coverage : 0;
          if (coverage > 0) {
            const dx = dxData ? (dxData[localIdx] ?? 0) : 0;
            const dy = dyData ? (dyData[localIdx] ?? 0) : 0;
            if (dx === 0 && dy === 0) {
              sampleBgClamped(bgData, size, maxCoord, u, v, bgTap);
            } else {
              sampleBgSharp(
                bgData,
                size,
                maxCoord,
                texel,
                minFrameU,
                maxFrameU,
                minFrameV,
                maxFrameV,
                spread,
                u,
                v,
                dx,
                dy,
                bgTap,
              );
            }
            b0 = (bgTap[0] ?? 0) * baseAlpha;
            b1 = (bgTap[1] ?? 0) * baseAlpha;
            b2 = (bgTap[2] ?? 0) * baseAlpha;
          }
        } else {
          sampleBgClamped(bgData, size, maxCoord, u, v, bgTap);
          b0 = bgTap[0] ?? 0;
          b1 = bgTap[1] ?? 0;
          b2 = bgTap[2] ?? 0;
        }
        if (params.transparent) {
          baseAlpha *= bgTap[3] ?? 0;
        }
        const target = (outRow + bxIdx) * 4;
        const canvasIdx4 = (canvasRow + x) * 4;
        const sa = shadowData ? (shadowData[canvasIdx4 + 3] ?? 0) : 0;
        if (sa > 0 && shadowData && !params.transparent) {
          const aS = sa * shadowAlpha;
          const invBase = 1 - baseAlpha;
          const invS = 1 - aS;
          const invSa = 1 / sa;
          const cs0 = (shadowData[canvasIdx4] ?? 0) * invSa * aS;
          const cs1 = (shadowData[canvasIdx4 + 1] ?? 0) * invSa * aS;
          const cs2 = (shadowData[canvasIdx4 + 2] ?? 0) * invSa * aS;
          blurredData[target] = cs0 * invBase + b0 * invS + cs0 * b0;
          blurredData[target + 1] = cs1 * invBase + b1 * invS + cs1 * b1;
          blurredData[target + 2] = cs2 * invBase + b2 * invS + cs2 * b2;
          blurredData[target + 3] = aS + baseAlpha - aS * baseAlpha;
        } else {
          blurredData[target] = b0;
          blurredData[target + 1] = b1;
          blurredData[target + 2] = b2;
          blurredData[target + 3] = baseAlpha;
        }
      }
    }
    blurPlanes(blurredData, bGridW, 4, params.blurRadiusPx / blurScale, { x0: 0, y0: 0, x1: bGridW, y1: bGridH });
  }

  const frost = blur01 * params.frostiness;
  const ft0 = params.darkMode ? DarkFrostTint0 : 1;
  const ft1 = params.darkMode ? DarkFrostTint1 : 1;
  const ft2 = params.darkMode ? DarkFrostTint2 : 1;
  const invBh = 1 / Math.max(bh, Epsilon);
  const translucency = params.translucency;
  const covData = geometry.coverage;
  const dxData = geometry.dispX;
  const dyData = geometry.dispY;
  const fieldDist = field?.distance;
  const fieldNx = field?.normalX;
  const fieldNy = field?.normalY;
  const outData = output.data;
  const color = new Float64Array(3);
  const dark = new Float64Array(3);
  const useSharpBg = refract || (blurredData !== undefined && blur01 > 0);
  const hiDistLimit = maxHighlightDist + 3;
  const loDistLimit = minHighlightInset - 3;
  const maxBgX = bGridW - 1;
  const maxBgY = bGridH - 1;

  for (let y = rect.y0; y < rect.y1; y++) {
    const v = (y + 0.5) * texel;
    const tY = clamp((v - by) * invBh);
    const fade = clamp(1 - translucency * tY);
    const fadeFactor = fade * fade * (3 - 2 * fade);
    const canvasRow = y * size;
    const sdfRow = (y - sdfRect.y0) * sdfW;
    const blurYf = useHalfBlur ? (y - blurRect.y0 + 0.5) * 0.5 - 0.5 : y - blurRect.y0;
    const blurTop = blurYf < 0 ? 0 : blurYf > maxBgY ? maxBgY : Math.floor(blurYf);
    const blurBot = blurTop < maxBgY ? blurTop + 1 : maxBgY;
    const blurFy = useHalfBlur ? Math.max(0, Math.min(1, blurYf - blurTop)) : 0;
    const blurRow0 = blurTop * bGridW;
    const blurRow1 = blurBot * bGridW;

    for (let x = rect.x0; x < rect.x1; x++) {
      const source = (canvasRow + x) * 4;
      const alpha = layerData[source + 3] ?? 0;
      if (!useSdf && alpha <= 0) {
        continue;
      }
      const localIdx = sdfRow + (x - sdfRect.x0);
      const dpx = fieldDist ? (fieldDist[localIdx] ?? 0) : 0;
      const paintAlpha = getPaintAlpha(params.paintAlpha, canvasRow + x);
      const coverage = (covData[localIdx] ?? 0) * (field ? paintAlpha : 1);
      if (alpha <= 0 && coverage <= 0 && !(outset && dpx > darklightInset - 1)) {
        continue;
      }
      const u = (x + 0.5) * texel;

      const sa = shadowData ? (shadowData[source + 3] ?? 0) : 0;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let mul0 = 1;
      let mul1 = 1;
      let mul2 = 1;
      if (sa > 0 && shadowData) {
        const invSa = 1 / sa;
        sr = (shadowData[source] ?? 0) * invSa;
        sg = (shadowData[source + 1] ?? 0) * invSa;
        sb = (shadowData[source + 2] ?? 0) * invSa;
        const aS = sa * shadowAlpha;
        mul0 = 1 + (sr - 1) * aS;
        mul1 = 1 + (sg - 1) * aS;
        mul2 = 1 + (sb - 1) * aS;
      }

      // Glass background: blurred, or sharp and displaced, then frosted.
      let bg0: number;
      let bg1: number;
      let bg2: number;
      let bgAlpha = 1;
      let usedBlurred = false;
      if (blurredData && blur01 > 0) {
        let br0: number;
        let br1: number;
        let br2: number;
        let ba: number;
        if (useHalfBlur) {
          const blurXf = (x - blurRect.x0 + 0.5) * 0.5 - 0.5;
          const blurLeft = blurXf < 0 ? 0 : blurXf > maxBgX ? maxBgX : Math.floor(blurXf);
          const blurRight = blurLeft < maxBgX ? blurLeft + 1 : maxBgX;
          const blurFx = Math.max(0, Math.min(1, blurXf - blurLeft));
          const invFx = 1 - blurFx;
          const invFy = 1 - blurFy;
          const w00 = invFx * invFy;
          const w10 = blurFx * invFy;
          const w01 = invFx * blurFy;
          const w11 = blurFx * blurFy;
          const i00 = (blurRow0 + blurLeft) * 4;
          const i10 = (blurRow0 + blurRight) * 4;
          const i01 = (blurRow1 + blurLeft) * 4;
          const i11 = (blurRow1 + blurRight) * 4;
          br0 =
            (blurredData[i00] ?? 0) * w00 +
            (blurredData[i10] ?? 0) * w10 +
            (blurredData[i01] ?? 0) * w01 +
            (blurredData[i11] ?? 0) * w11;
          br1 =
            (blurredData[i00 + 1] ?? 0) * w00 +
            (blurredData[i10 + 1] ?? 0) * w10 +
            (blurredData[i01 + 1] ?? 0) * w01 +
            (blurredData[i11 + 1] ?? 0) * w11;
          br2 =
            (blurredData[i00 + 2] ?? 0) * w00 +
            (blurredData[i10 + 2] ?? 0) * w10 +
            (blurredData[i01 + 2] ?? 0) * w01 +
            (blurredData[i11 + 2] ?? 0) * w11;
          ba =
            (blurredData[i00 + 3] ?? 0) * w00 +
            (blurredData[i10 + 3] ?? 0) * w10 +
            (blurredData[i01 + 3] ?? 0) * w01 +
            (blurredData[i11 + 3] ?? 0) * w11;
        } else {
          const bIdx = (blurRow0 + (x - blurRect.x0)) * 4;
          br0 = blurredData[bIdx] ?? 0;
          br1 = blurredData[bIdx + 1] ?? 0;
          br2 = blurredData[bIdx + 2] ?? 0;
          ba = blurredData[bIdx + 3] ?? 0;
        }
        if (ba > Epsilon) {
          const invBa = 1 / ba;
          bg0 = br0 * invBa;
          bg1 = br1 * invBa;
          bg2 = br2 * invBa;
          if (params.transparent) {
            bgAlpha = ba;
          }
          usedBlurred = true;
        } else {
          bg0 = 0;
          bg1 = 0;
          bg2 = 0;
        }
      } else {
        bg0 = 0;
        bg1 = 0;
        bg2 = 0;
      }

      if (!usedBlurred) {
        const dx = dxData ? (dxData[localIdx] ?? 0) : 0;
        const dy = dyData ? (dyData[localIdx] ?? 0) : 0;
        if (useSharpBg && (dx !== 0 || dy !== 0)) {
          sampleBgSharp(
            bgData,
            size,
            maxCoord,
            texel,
            minFrameU,
            maxFrameU,
            minFrameV,
            maxFrameV,
            spread,
            u,
            v,
            dx,
            dy,
            bgTap,
          );
        } else {
          sampleBgClamped(bgData, size, maxCoord, u, v, bgTap);
        }
        bgAlpha = bgTap[3] ?? 1;
        const invAlpha = 1 / Math.max(bgAlpha, Epsilon);
        bg0 = (bgTap[0] ?? 0) * mul0 * invAlpha;
        bg1 = (bgTap[1] ?? 0) * mul1 * invAlpha;
        bg2 = (bgTap[2] ?? 0) * mul2 * invAlpha;
      }
      if (frost > 0) {
        bg0 += (ft0 - bg0) * frost;
        bg1 += (ft1 - bg1) * frost;
        bg2 += (ft2 - bg2) * frost;
      }

      // Uncovered pixels stay transparent as the face fades down the layer frame.
      const contentAlpha = alpha * fadeFactor;
      const covWeight = coverage * bgAlpha * (1 - contentAlpha);
      let outAlpha = contentAlpha + covWeight;
      let lr = 0;
      let lg = 0;
      let lb = 0;
      if (alpha > 0) {
        const invAlpha = 1 / alpha;
        lr = (layerData[source] ?? 0) * invAlpha;
        lg = (layerData[source + 1] ?? 0) * invAlpha;
        lb = (layerData[source + 2] ?? 0) * invAlpha;
      }
      if (clearMask > 0) {
        lr = clearMask * (Luma.red * lr + Luma.green * lg + Luma.blue * lb);
        lg = 1;
        lb = 0;
      }
      const invOut = 1 / Math.max(outAlpha, Epsilon);
      let c0 = (lr * contentAlpha + bg0 * covWeight) * invOut;
      let c1 = (lg * contentAlpha + bg1 * covWeight) * invOut;
      let c2 = (lb * contentAlpha + bg2 * covWeight) * invOut;
      if (sa > 0 && overdrawAlpha > 0) {
        const overdraw = sa * overdrawAlpha * alpha;
        c0 *= 1 + (sr - 1) * overdraw;
        c1 *= 1 + (sg - 1) * overdraw;
        c2 *= 1 + (sb - 1) * overdraw;
      }

      if (lit && fieldNx && fieldNy && dpx <= hiDistLimit && dpx >= loDistLimit) {
        color[0] = c0;
        color[1] = c1;
        color[2] = c2;
        const nx = fieldNx[localIdx] ?? 0;
        const ny = fieldNy[localIdx] ?? 0;
        const aa = AntialiasWidth * Math.max(Math.abs(nx) + Math.abs(ny), 1);
        let darkAmount = 0;
        for (let light = FirstDarklight; light < HighlightCount; light++) {
          const amount = getGlassHighlight(highlights, light, dpx, nx, ny, aa);
          if (amount > 0) {
            darkAmount += amount;
            if (!outset) {
              darken(color, amount, clearMask);
            }
          }
        }
        for (let light = 0; light < FirstDarklight; light++) {
          const amount = getGlassHighlight(highlights, light, dpx, nx, ny, aa);
          if (amount > 0) {
            lighten(color, amount, clearMask);
          }
        }
        darkAmount *= paintAlpha;
        if (outset && darkAmount > 0) {
          sampleBgClamped(bgData, size, maxCoord, u, v, dark);
          dark[0] = (dark[0] ?? 0) * mul0;
          dark[1] = (dark[1] ?? 0) * mul1;
          dark[2] = (dark[2] ?? 0) * mul2;
          darken(dark, 1, clearMask);
          const combined = outAlpha + darkAmount * (1 - outAlpha);
          const invComb = 1 / Math.max(combined, Epsilon);
          const dWeight = darkAmount * (1 - outAlpha);
          color[0] = ((color[0] ?? 0) * outAlpha + (dark[0] ?? 0) * dWeight) * invComb;
          color[1] = ((color[1] ?? 0) * outAlpha + (dark[1] ?? 0) * dWeight) * invComb;
          color[2] = ((color[2] ?? 0) * outAlpha + (dark[2] ?? 0) * dWeight) * invComb;
          outAlpha = combined;
        }
        c0 = color[0] ?? 0;
        c1 = color[1] ?? 0;
        c2 = color[2] ?? 0;
      }

      // The caller composites this layer over the same backdrop we just sampled. Remove
      // the overlapping contribution so a translucent plate doesn't get painted twice.
      const backdropAlpha = params.transparent ? (bgData[source + 3] ?? 0) : 0;
      if (backdropAlpha > 0 && backdropAlpha < 1 && covWeight > 0) {
        // Solve source-over for the alpha already provided by the destination. Cap the
        // subtraction at the sampled amount when refraction reaches a clearer pixel.
        const overlap =
          coverage * (1 - contentAlpha) * Math.min(bgAlpha / backdropAlpha, (1 - clamp(bgAlpha)) / (1 - backdropAlpha));
        const remaining = clamp(outAlpha - backdropAlpha * overlap);
        outData[source] = Math.min(remaining, Math.max(0, c0 * outAlpha - (bgData[source] ?? 0) * overlap));
        outData[source + 1] = Math.min(remaining, Math.max(0, c1 * outAlpha - (bgData[source + 1] ?? 0) * overlap));
        outData[source + 2] = Math.min(remaining, Math.max(0, c2 * outAlpha - (bgData[source + 2] ?? 0) * overlap));
        outData[source + 3] = remaining;
        continue;
      }
      const finalAlpha = clamp(outAlpha);
      outData[source] = clamp(c0) * finalAlpha;
      outData[source + 1] = clamp(c1) * finalAlpha;
      outData[source + 2] = clamp(c2) * finalAlpha;
      outData[source + 3] = finalAlpha;
    }
  }
  return { surface: output, rect };
}

function findAlphaBounds(data: Float32Array, size: number, within: PixelRect): PixelRect | null {
  let minX = within.x1;
  let minY = within.y1;
  let maxX = -1;
  let maxY = -1;
  for (let y = within.y0; y < within.y1; y++) {
    const rowOffset = y * size;
    for (let x = within.x0; x < within.x1; x++) {
      if ((data[(rowOffset + x) * 4 + 3] ?? 0) > 0) {
        if (x < minX) {
          minX = x;
        }
        if (x > maxX) {
          maxX = x;
        }
        if (y < minY) {
          minY = y;
        }
        if (y > maxY) {
          maxY = y;
        }
      }
    }
  }
  return maxX < 0 ? null : { x0: minX, y0: minY, x1: maxX + 1, y1: maxY + 1 };
}

function clamp(value: number) {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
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

function getPaintAlpha(paint: LiquidGlassParams['paintAlpha'], index: number) {
  return typeof paint === 'number' ? paint : (paint?.[index] ?? 1);
}

function getLayerField(
  layer: Surface,
  rect: PixelRect,
  reach: number,
  reuse: boolean,
  paintAlpha: LiquidGlassParams['paintAlpha'],
) {
  if (!reuse) {
    return buildLayerFieldLocal(layer.data, layer.width, rect, reach, paintAlpha);
  }
  const key = `${rect.x0}:${rect.y0}:${rect.x1}:${rect.y1}:${reach}`;
  const known = LayerFields.get(layer);
  if (known?.key === key) {
    return known.field;
  }
  const field = buildLayerFieldLocal(layer.data, layer.width, rect, reach, paintAlpha);
  LayerFields.set(layer, { key, field });
  return field;
}

/** Signed distance field built strictly on `rect` (`rw × rh` local grid) to avoid full-canvas allocations. */
function buildLayerFieldLocal(
  layerData: Float32Array,
  size: number,
  rect: PixelRect,
  reachPx: number,
  paintAlpha: LiquidGlassParams['paintAlpha'],
): SdfField {
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  const mask = new Float32Array(w * h);
  for (let ly = 0; ly < h; ly++) {
    const srcRow = (rect.y0 + ly) * size + rect.x0;
    const dstRow = ly * w;
    for (let lx = 0; lx < w; lx++) {
      // The distance field follows the artwork's 50% coverage contour. Otherwise the
      // highlights disappear below half opacity or track an interior gradient stop.
      const opacity = getPaintAlpha(paintAlpha, srcRow + lx);
      mask[dstRow + lx] = opacity > 0 ? (layerData[(srcRow + lx) * 4 + 3] ?? 0) / opacity : 0;
    }
  }
  const localRect: PixelRect = { x0: 0, y0: 0, x1: w, y1: h };
  blurPlanes(mask, w, 1, Math.min(SdfSmoothing * size, SdfSmoothingMax), localRect);
  return buildSdfFieldRect(mask, w, h, localRect, reachPx);
}

interface EdgeGeometry {
  /** Antialiased coverage of the silhouette, indexed on `rect` (`w × h`). */
  readonly coverage: Float32Array;
  /** Refraction displacement in UV units (allocated only when refraction is enabled). */
  readonly dispX: Float32Array | undefined;
  readonly dispY: Float32Array | undefined;
}

/** Coverage and refraction displacement on `rect` (`w × h`), with `fwidth` taken over 2 × 2 quads. */
function getEdgeGeometryLocal(
  field: SdfField | undefined,
  layerData: Float32Array,
  size: number,
  rect: PixelRect,
  refract: boolean,
  heightPx: number,
  saturationPx: number,
  params: LiquidGlassParams,
): EdgeGeometry {
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  const total = w * h;
  const coverage = new Float32Array(total);
  if (!field) {
    for (let ly = 0; ly < h; ly++) {
      const srcRow = (rect.y0 + ly) * size + rect.x0;
      const dstRow = ly * w;
      for (let lx = 0; lx < w; lx++) {
        coverage[dstRow + lx] = layerData[(srcRow + lx) * 4 + 3] ?? 0;
      }
    }
    return { coverage, dispX: undefined, dispY: undefined };
  }

  const dispX = refract ? new Float32Array(total) : undefined;
  const dispY = refract ? new Float32Array(total) : undefined;
  const distance = field.distance;
  const normalX = field.normalX;
  const normalY = field.normalY;
  const maxX = w - 1;
  const maxY = h - 1;
  const strength = params.refractionStrengthPx / size;
  const invHeight = 1 / heightPx;

  for (let ly = 0; ly < h; ly++) {
    const rowOffset = ly * w;
    const top = ly & ~1;
    const topRow = top * w;
    const botRow = (top + 1 <= maxY ? top + 1 : maxY) * w;
    for (let lx = 0; lx < w; lx++) {
      const index = rowOffset + lx;
      const dpx = distance[index] ?? 0;
      const left = lx & ~1;
      const right = left + 1 <= maxX ? left + 1 : maxX;

      const dLeft = distance[rowOffset + left] ?? 0;
      const dRight = distance[rowOffset + right] ?? 0;
      const dTop = distance[topRow + lx] ?? 0;
      const dBot = distance[botRow + lx] ?? 0;

      const dc = dpx < -CoverageClampPx ? -CoverageClampPx : dpx > CoverageClampPx ? CoverageClampPx : dpx;
      const cL = dLeft < -CoverageClampPx ? -CoverageClampPx : dLeft > CoverageClampPx ? CoverageClampPx : dLeft;
      const cR = dRight < -CoverageClampPx ? -CoverageClampPx : dRight > CoverageClampPx ? CoverageClampPx : dRight;
      const cT = dTop < -CoverageClampPx ? -CoverageClampPx : dTop > CoverageClampPx ? CoverageClampPx : dTop;
      const cB = dBot < -CoverageClampPx ? -CoverageClampPx : dBot > CoverageClampPx ? CoverageClampPx : dBot;
      const fdc = Math.abs(cR - cL) + Math.abs(cB - cT);
      coverage[index] = clamp(dc / (fdc > Epsilon ? fdc : Epsilon) + 0.5);

      if (!refract || dpx >= saturationPx) {
        continue;
      }
      const sL = dLeft < saturationPx ? dLeft : saturationPx;
      const sR = dRight < saturationPx ? dRight : saturationPx;
      const sT = dTop < saturationPx ? dTop : saturationPx;
      const sB = dBot < saturationPx ? dBot : saturationPx;
      const fw = Math.abs(sR - sL) + Math.abs(sB - sT);
      const u = 1 - clamp(dpx * invHeight);
      const inner = clamp((heightPx - dpx) / (fw > Epsilon ? fw : Epsilon) + 0.5);
      const under = 1 - u * u;
      const amount = strength * (1 - (under > 0 ? Math.sqrt(under) : 0)) * inner;
      if (dispX && dispY) {
        dispX[index] = -(normalX[index] ?? 0) * amount;
        dispY[index] = -(normalY[index] ?? 0) * amount;
      }
    }
  }
  return { coverage, dispX, dispY };
}

/** Clamped bilinear RGB or premultiplied RGBA sample at UV `(u, v)`. */
function sampleBgClamped(data: Float32Array, size: number, maxCoord: number, u: number, v: number, out: Float64Array) {
  const cu = u < UvClamp ? UvClamp : u > 1 - UvClamp ? 1 - UvClamp : u;
  const cv = v < UvClamp ? UvClamp : v > 1 - UvClamp ? 1 - UvClamp : v;
  const x = cu * size - 0.5;
  const y = cv * size - 0.5;
  const cx = x < 0 ? 0 : x > maxCoord ? maxCoord : x;
  const cy = y < 0 ? 0 : y > maxCoord ? maxCoord : y;
  const left = Math.floor(cx);
  const top = Math.floor(cy);
  const right = left < maxCoord ? left + 1 : maxCoord;
  const bottom = top < maxCoord ? top + 1 : maxCoord;
  const fx = cx - left;
  const fy = cy - top;
  const invFx = 1 - fx;
  const invFy = 1 - fy;
  const w00 = invFx * invFy;
  const w10 = fx * invFy;
  const w01 = invFx * fy;
  const w11 = fx * fy;
  const i00 = (top * size + left) * 4;
  const i10 = (top * size + right) * 4;
  const i01 = (bottom * size + left) * 4;
  const i11 = (bottom * size + right) * 4;
  out[0] = (data[i00] ?? 0) * w00 + (data[i10] ?? 0) * w10 + (data[i01] ?? 0) * w01 + (data[i11] ?? 0) * w11;
  out[1] =
    (data[i00 + 1] ?? 0) * w00 + (data[i10 + 1] ?? 0) * w10 + (data[i01 + 1] ?? 0) * w01 + (data[i11 + 1] ?? 0) * w11;
  out[2] =
    (data[i00 + 2] ?? 0) * w00 + (data[i10 + 2] ?? 0) * w10 + (data[i01 + 2] ?? 0) * w01 + (data[i11 + 2] ?? 0) * w11;
  if (out.length === 4) {
    out[3] =
      (data[i00 + 3] ?? 0) * w00 + (data[i10 + 3] ?? 0) * w10 + (data[i01 + 3] ?? 0) * w01 + (data[i11 + 3] ?? 0) * w11;
  }
}

/** Single-channel clamped bilinear sample for chromatic aberration taps. */
function sampleBgChannel(
  data: Float32Array,
  size: number,
  maxCoord: number,
  minU: number,
  maxU: number,
  minV: number,
  maxV: number,
  u: number,
  v: number,
  channel: number,
) {
  const cu = u < minU ? minU : u > maxU ? maxU : u;
  const cv = v < minV ? minV : v > maxV ? maxV : v;
  const x = cu * size - 0.5;
  const y = cv * size - 0.5;
  const cx = x < 0 ? 0 : x > maxCoord ? maxCoord : x;
  const cy = y < 0 ? 0 : y > maxCoord ? maxCoord : y;
  const left = Math.floor(cx);
  const top = Math.floor(cy);
  const right = left < maxCoord ? left + 1 : maxCoord;
  const bottom = top < maxCoord ? top + 1 : maxCoord;
  const fx = cx - left;
  const fy = cy - top;
  const invFx = 1 - fx;
  const invFy = 1 - fy;
  const i00 = (top * size + left) * 4 + channel;
  const i10 = (top * size + right) * 4 + channel;
  const i01 = (bottom * size + left) * 4 + channel;
  const i11 = (bottom * size + right) * 4 + channel;
  return (
    (data[i00] ?? 0) * (invFx * invFy) +
    (data[i10] ?? 0) * (fx * invFy) +
    (data[i01] ?? 0) * (invFx * fy) +
    (data[i11] ?? 0) * (fx * fy)
  );
}

/** Four rotated-grid supersampling taps around `(u, v)` displaced by `(dispX, dispY)`. */
function sampleBgSharp(
  data: Float32Array,
  size: number,
  maxCoord: number,
  texel: number,
  minU: number,
  maxU: number,
  minV: number,
  maxV: number,
  spread: number,
  u: number,
  v: number,
  dispX: number,
  dispY: number,
  out: Float64Array,
) {
  const u0 = u - 0.125 * texel;
  const v0 = v - 0.375 * texel;
  const u1 = u + 0.375 * texel;
  const v1 = v - 0.125 * texel;
  const u2 = u - 0.375 * texel;
  const v2 = v + 0.125 * texel;
  const u3 = u + 0.125 * texel;
  const v3 = v + 0.375 * texel;

  if (out.length === 4) {
    // Alpha follows the undistributed (green) ray even with chromatic aberration.
    out[3] =
      (sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u0 + dispX, v0 + dispY, 3) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u1 + dispX, v1 + dispY, 3) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u2 + dispX, v2 + dispY, 3) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u3 + dispX, v3 + dispY, 3)) *
      0.25;
  }
  if (spread > 0) {
    const dxR = dispX * (1 - spread);
    const dyR = dispY * (1 - spread);
    const dxB = dispX * (1 + spread);
    const dyB = dispY * (1 + spread);
    out[0] =
      (sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u0 + dxR, v0 + dyR, 0) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u1 + dxR, v1 + dyR, 0) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u2 + dxR, v2 + dyR, 0) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u3 + dxR, v3 + dyR, 0)) *
      0.25;
    out[1] =
      (sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u0 + dispX, v0 + dispY, 1) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u1 + dispX, v1 + dispY, 1) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u2 + dispX, v2 + dispY, 1) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u3 + dispX, v3 + dispY, 1)) *
      0.25;
    out[2] =
      (sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u0 + dxB, v0 + dyB, 2) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u1 + dxB, v1 + dyB, 2) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u2 + dxB, v2 + dyB, 2) +
        sampleBgChannel(data, size, maxCoord, minU, maxU, minV, maxV, u3 + dxB, v3 + dyB, 2)) *
      0.25;
    return;
  }

  let r = 0;
  let g = 0;
  let b = 0;
  for (let tap = 0; tap < 4; tap++) {
    const tu = (tap === 0 ? u0 : tap === 1 ? u1 : tap === 2 ? u2 : u3) + dispX;
    const tv = (tap === 0 ? v0 : tap === 1 ? v1 : tap === 2 ? v2 : v3) + dispY;
    const cu = tu < minU ? minU : tu > maxU ? maxU : tu;
    const cv = tv < minV ? minV : tv > maxV ? maxV : tv;
    const x = cu * size - 0.5;
    const y = cv * size - 0.5;
    const cx = x < 0 ? 0 : x > maxCoord ? maxCoord : x;
    const cy = y < 0 ? 0 : y > maxCoord ? maxCoord : y;
    const left = Math.floor(cx);
    const top = Math.floor(cy);
    const right = left < maxCoord ? left + 1 : maxCoord;
    const bottom = top < maxCoord ? top + 1 : maxCoord;
    const fx = cx - left;
    const fy = cy - top;
    const invFx = 1 - fx;
    const invFy = 1 - fy;
    const w00 = invFx * invFy;
    const w10 = fx * invFy;
    const w01 = invFx * fy;
    const w11 = fx * fy;
    const i00 = (top * size + left) * 4;
    const i10 = (top * size + right) * 4;
    const i01 = (bottom * size + left) * 4;
    const i11 = (bottom * size + right) * 4;
    r += (data[i00] ?? 0) * w00 + (data[i10] ?? 0) * w10 + (data[i01] ?? 0) * w01 + (data[i11] ?? 0) * w11;
    g +=
      (data[i00 + 1] ?? 0) * w00 + (data[i10 + 1] ?? 0) * w10 + (data[i01 + 1] ?? 0) * w01 + (data[i11 + 1] ?? 0) * w11;
    b +=
      (data[i00 + 2] ?? 0) * w00 + (data[i10 + 2] ?? 0) * w10 + (data[i01 + 2] ?? 0) * w01 + (data[i11 + 2] ?? 0) * w11;
  }
  out[0] = r * 0.25;
  out[1] = g * 0.25;
  out[2] = b * 0.25;
}

/** Icon Composer's `glassHighlight`: a band inside the edge, shaped by the light direction. */
function getGlassHighlight(uniforms: Float64Array, light: number, dpx: number, nx: number, ny: number, aa: number) {
  const base = light * HighlightStride;
  const opacity = uniforms[base + 7] ?? 0;
  if (opacity <= 0) {
    return 0;
  }
  const height = uniforms[base] ?? 0;
  const inset = uniforms[base + 1] ?? 0;
  const d = dpx - inset;
  const invAa = 1 / aa;
  const band = clamp(d * invAa + 0.5) * clamp((height - d) * invAa + 0.5);
  if (band <= 0) {
    return 0;
  }
  const cosSpread = uniforms[base + 2] ?? 0;
  const bias = uniforms[base + 3] ?? 0;
  const curvature = uniforms[base + 4] ?? 0;
  const lx = uniforms[base + 5] ?? 0;
  const ly = uniforms[base + 6] ?? 0;
  const k = smoothstep(clamp((height - 1) * 0.5)) * curvature;
  const profile = 1 + (1 - clamp(d / height) - 1) * k;
  const denom = 1 - cosSpread;
  const facing = clamp((lx * nx + ly * ny - cosSpread) / (denom > MinDivisor ? denom : MinDivisor)) * profile;
  const biasDenom = 1 + (1 - facing) * bias;
  return ((band * facing) / (biasDenom > MinDivisor ? biasDenom : MinDivisor)) * opacity;
}

function smoothstep(t: number) {
  return t * t * (3 - 2 * t);
}

function applyVcm(color: Float64Array, vcm: Vcm, amount: number) {
  const c0 = color[0] ?? 0;
  const c1 = color[1] ?? 0;
  const c2 = color[2] ?? 0;
  const luma = Luma.red * c0 + Luma.green * c1 + Luma.blue * c2;
  const base = vcm.black + (vcm.white - vcm.black) * luma;
  const sat = vcm.sat;
  color[0] = c0 + (clamp(base + sat * (c0 - luma)) - c0) * amount;
  color[1] = c1 + (clamp(base + sat * (c1 - luma)) - c1) * amount;
  color[2] = c2 + (clamp(base + sat * (c2 - luma)) - c2) * amount;
}

/** Darklight: the darklight color matrix, or in the Clear mask a multiply of G. */
function darken(color: Float64Array, amount: number, clearMask: number) {
  if (clearMask > 0) {
    color[1] = (color[1] ?? 0) * (1 - amount);
    return;
  }
  applyVcm(color, DarklightVcm, amount);
}

/** Highlight: the highlight color matrix, or in the Clear mask a screen of R. */
function lighten(color: Float64Array, amount: number, clearMask: number) {
  if (clearMask > 0) {
    color[0] = 1 - (1 - (color[0] ?? 0)) * (1 - amount);
    return;
  }
  applyVcm(color, HighlightVcm, amount);
}
