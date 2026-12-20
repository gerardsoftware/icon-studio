// Ported from Liquid Composer 2.1.0, shaders/liquidGlass.frag.glsl (SDF_FIELD).
// MIT License, Copyright (c) 2026 Eddu (see THIRD_PARTY_NOTICES.md).
import { DarklightVcm, HighlightVcm } from './glass-contract.ts';
import type { Vcm } from './glass-contract.ts';
import { Luma } from './pixel-buffer.ts';

export type ShadowMode = 'none' | 'black' | 'rgba';

export interface BlurShaderVariant {
  readonly mode: 'shadow' | 'direct' | 'refractOpaque' | 'refractGeneral' | 'full';
  readonly spread: boolean;
  readonly transparent: boolean;
  readonly hasShadow: boolean;
  readonly blackShadow: boolean;
  readonly inBounds: boolean;
}

export interface GlassInteriorVariant {
  readonly useBlur: boolean;
  readonly directInBounds: boolean;
  readonly constInk: boolean;
  readonly shadowMode: ShadowMode;
  readonly hasShadow: boolean;
  readonly hasOverdraw: boolean;
  readonly hasFrost: boolean;
  readonly hasTranslucency: boolean;
  readonly opaquePaint: boolean;
  readonly longLight: boolean;
}

export interface GlassGeneralVariant {
  readonly useField: boolean;
  readonly useBlur: boolean;
  readonly blurOpaque: boolean;
  readonly directInBounds: boolean;
  readonly refract: boolean;
  readonly spread: boolean;
  readonly transparent: boolean;
  readonly clearMask: boolean;
  readonly shadowMode: ShadowMode;
  readonly hasShadow: boolean;
  readonly hasOverdraw: boolean;
  readonly hasFrost: boolean;
  readonly hasTranslucency: boolean;
  readonly outset: boolean;
  readonly hasDark: boolean;
  readonly hasShort: boolean;
  readonly hasLong: boolean;
}

const LumaConst = `const float3 luma = float3(${Luma.red}, ${Luma.green}, ${Luma.blue});`;
function illumination(vcm: Vcm) {
  return `float y = dot(color, luma);
    float base = mix(${vcm.black}, ${vcm.white}, y);
    float3 lit = saturate(base + ${vcm.sat} * (color - y));`;
}

const DirectHelper = `
float4 direct(float2 pBg) {
    return background.eval(clamp(pBg, directLo, directHi));
}
`;

function rayHelper(inBounds: boolean): string {
  if (inBounds) {
    return `
float4 ray(float2 pBg) {
    return 0.25 * (
        background.eval(pBg + float2(-0.125, -0.375)) +
        background.eval(pBg + float2( 0.375, -0.125)) +
        background.eval(pBg + float2(-0.375,  0.125)) +
        background.eval(pBg + float2( 0.125,  0.375)));
}
`;
  }
  return `
float4 ray(float2 pBg) {
    return 0.25 * (
        background.eval(clamp(pBg + float2(-0.125, -0.375), rayLo, rayHi)) +
        background.eval(clamp(pBg + float2( 0.375, -0.125), rayLo, rayHi)) +
        background.eval(clamp(pBg + float2(-0.375,  0.125), rayLo, rayHi)) +
        background.eval(clamp(pBg + float2( 0.125,  0.375), rayLo, rayHi)));
}
`;
}

function refractionHelpers(spread: boolean): string {
  const chromatic = spread
    ? `
    if (spread > 0) {
        sampleColor.r = ray(pBg + delta * (1 - spread)).r;
        sampleColor.b = ray(pBg + delta * (1 + spread)).b;
    }`
    : '';
  return `${rayHelper(false)}
float depthWidth(float2 fp, float distancePx) {
    float2 stepPx = 1 - 2 * mod(floor(fp), 2);
    float2 neighbors = float2(field.eval(fp + float2(stepPx.x, 0)).r,
                              field.eval(fp + float2(0, stepPx.y)).r);
    float2 depth = abs(min(neighbors, saturationPx) - min(distancePx, saturationPx));
    return max(depth.x + depth.y, epsilon);
}

float4 refracted(float2 pBg, float3 geometry, float2 fp) {
    float d = geometry.x;
    if (d >= saturationPx || d >= heightPx) return direct(pBg);
    float u = 1 - saturate(d * invHeightPx);
    float inner = 1.0;
    if (d > heightPx - 5.0) {
        inner = saturate((heightPx - d) / depthWidth(fp, d) + 0.5);
    }
    float2 delta = -geometry.yz * strength * (1 - sqrt(max(0.0, 1 - u * u))) * inner;
    if (all(equal(delta, float2(0)))) return direct(pBg);
    float4 sampleColor = ray(pBg + delta);${chromatic}
    return sampleColor;
}
`;
}

function shadowModeCode(mode: ShadowMode): string {
  return mode === 'none' ? '0' : mode === 'black' ? '1' : '2';
}

export function getBlurShaderKey(v: BlurShaderVariant): string {
  return `b:${v.mode}:${Number(v.spread)}${Number(v.transparent)}${Number(v.hasShadow)}${Number(v.blackShadow)}${Number(v.inBounds)}`;
}

export function buildBlurSourceShader(v: BlurShaderVariant): string {
  if (v.mode === 'shadow') {
    return `
uniform shader shadow;
uniform float shadowAlpha;
half4 main(float2 grid) {
    ${v.blackShadow ? 'return half4(0, 0, 0, shadow.eval(grid).a * shadowAlpha);' : 'return shadow.eval(grid) * shadowAlpha;'}
}
`;
  }

  if (v.mode === 'direct') {
    const bgExpr = v.inBounds
      ? 'background.eval(grid)'
      : 'background.eval(clamp(bgBlurOrigin + grid * blurScale, directLo, directHi))';
    const coordUniforms = v.inBounds
      ? ''
      : `uniform float2 bgBlurOrigin;
uniform float2 directLo;
uniform float2 directHi;
uniform float blurScale;`;
    const body = v.hasShadow
      ? v.blackShadow && !v.transparent
        ? `float s = shadow.eval(grid).a * shadowAlpha;
    return half4(base.rgb * (1 - s), 1);`
        : `${v.transparent ? '' : 'base.a = 1;'}
    float4 shade = shadow.eval(grid) * shadowAlpha;
    return shade * (1 - base.a) + base * (1 - shade.a) + shade * base;`
      : v.transparent
        ? 'return base;'
        : 'return half4(base.rgb, 1);';

    return `
uniform shader background;
${v.hasShadow ? 'uniform shader shadow;' : ''}
${coordUniforms}
${v.hasShadow ? 'uniform float shadowAlpha;' : ''}
half4 main(float2 grid) {
    float4 base = ${bgExpr};
    ${body}
}
`;
  }

  if (v.mode === 'refractOpaque') {
    return `
uniform shader background;
uniform shader refMap;
${v.inBounds ? '' : 'uniform float2 rayLo;\nuniform float2 rayHi;'}
${rayHelper(v.inBounds)}
half4 main(float2 grid) {
    float4 rm = refMap.eval(grid);
    float4 base = ray(rm.xy);
    return ${v.hasShadow ? 'half4(base.rgb * rm.z, 1)' : 'half4(base.rgb, 1)'};
}
`;
  }

  if (v.mode === 'refractGeneral') {
    const shadowZero = v.hasShadow
      ? v.blackShadow
        ? 'return half4(0, 0, 0, shadow.eval(grid).a * shadowAlpha);'
        : 'return shadow.eval(grid) * shadowAlpha;'
      : 'return half4(0);';
    const sampleBlock = v.spread
      ? `float2 pBg = bgBlurOrigin + grid * blurScale;
    float4 base;
    if (rm.z > 0) {
        base = ray(pBg + rm.xy);
        base.r = ray(pBg + rm.xy * (1 - spread)).r;
        base.b = ray(pBg + rm.xy * (1 + spread)).b;
    } else {
        base = direct(pBg);
    }`
      : `float4 base = rm.z > 0 ? ray(rm.xy) : direct(rm.xy);`;
    const shadowBlend = v.hasShadow
      ? v.blackShadow
        ? `float s = shadow.eval(grid).a * shadowAlpha;
    return half4(base.rgb * (1 - s), s * (1 - base.a) + base.a);`
        : `float4 shade = shadow.eval(grid) * shadowAlpha;
    return shade * (1 - base.a) + base * (1 - shade.a) + shade * base;`
      : 'return base;';

    return `
uniform shader background;
uniform shader refMap;
${v.hasShadow ? 'uniform shader shadow;' : ''}
${v.spread ? 'uniform float2 bgBlurOrigin;\nuniform float blurScale;' : ''}
uniform float2 directLo;
uniform float2 directHi;
uniform float2 rayLo;
uniform float2 rayHi;
${v.spread ? 'uniform float spread;' : ''}
${v.hasShadow ? 'uniform float shadowAlpha;' : ''}
${DirectHelper}
${rayHelper(false)}
half4 main(float2 grid) {
    float4 rm = refMap.eval(grid);
    if (rm.w < 0) return half4(0);
    if (rm.w <= 0) {
        ${shadowZero}
    }
    ${sampleBlock}
    ${v.transparent ? '' : 'base.a = 1;'}
    base *= rm.w;
    ${shadowBlend}
}
`;
  }

  return `
uniform shader background;
${v.hasShadow ? 'uniform shader shadow;' : ''}
uniform float4 frame;
uniform float2 blurOrigin;
uniform float2 bgOrigin;
uniform float2 directLo;
uniform float2 directHi;
uniform float blurScale;
${v.hasShadow ? 'uniform float shadowAlpha;' : ''}
${DirectHelper}
half4 main(float2 grid) {
    float2 p = blurOrigin + grid * blurScale;
    if (any(lessThan(p, frame.xy)) || any(greaterThan(p, frame.xy + frame.zw))) return half4(0);
    float4 base = direct(p - bgOrigin);
    ${v.transparent ? '' : 'base.a = 1;'}
    ${
      v.hasShadow
        ? v.blackShadow && !v.transparent
          ? `float s = shadow.eval(grid).a * shadowAlpha;
    return half4(base.rgb * (1 - s), 1);`
          : `float4 shade = shadow.eval(grid) * shadowAlpha;
    return shade * (1 - base.a) + base * (1 - shade.a) + shade * base;`
        : 'return base;'
    }
}
`;
}

export function getGlassInteriorKey(v: GlassInteriorVariant): string {
  return (
    `gi:${Number(v.useBlur)}${Number(v.directInBounds)}${Number(v.constInk)}${shadowModeCode(v.shadowMode)}` +
    `${Number(v.hasShadow)}${Number(v.hasOverdraw)}${Number(v.hasFrost)}${Number(v.hasTranslucency)}` +
    `${Number(v.opaquePaint)}${Number(v.longLight)}`
  );
}

export function buildGlassInteriorShader(v: GlassInteriorVariant): string {
  const needsShadow = v.shadowMode !== 'none' && ((!v.useBlur && v.hasShadow) || v.hasOverdraw);
  const backdropShader = v.useBlur ? 'uniform shader blurred;' : 'uniform shader background;';
  const needsBgUniforms = !v.useBlur && !v.directInBounds;
  const backdropUniforms = needsBgUniforms
    ? `uniform float2 bgDelta;
uniform float2 directLo;
uniform float2 directHi;`
    : '';
  const directBgCall = v.directInBounds
    ? 'background.eval(local)'
    : 'background.eval(clamp(bgDelta + local, directLo, directHi))';

  const shadowFetch = !needsShadow
    ? ''
    : v.shadowMode === 'black'
      ? 'float shadeA = shadow.eval(local).a;'
      : `float4 shade = shadow.eval(local);
    float3 shadowDeltaRgb = shade.rgb - shade.a;`;

  const bgShadowMul =
    !v.useBlur && v.hasShadow && needsShadow
      ? v.shadowMode === 'black'
        ? ' * (1 - shadeA * shadowAlpha)'
        : ' * (1 + shadowDeltaRgb * shadowAlpha)'
      : '';

  const bgCompute = v.useBlur
    ? `float4 bg = blurred.eval(local);
    float3 bgRgb = bg.rgb / bg.a;`
    : `float3 bgRgb = ${directBgCall}.rgb${bgShadowMul};`;

  const longLightDecl = v.longLight ? LumaConst : '';
  const longLightApply = v.longLight
    ? `float aLong = hl.eval(local).b;
    ${illumination(HighlightVcm)}
    color = mix(color, lit, aLong);`
    : '';

  if (v.constInk) {
    const overdrawLine =
      v.hasOverdraw && needsShadow
        ? v.shadowMode === 'black'
          ? 'color *= 1 - shadeA * overdrawInkA;'
          : 'color *= 1 + shadowDeltaRgb * overdrawInkA;'
        : '';
    return `
${v.hasTranslucency ? 'uniform shader rowLut;' : ''}
${backdropShader}
${needsShadow ? 'uniform shader shadow;' : ''}
${v.longLight ? 'uniform shader hl;' : ''}
${v.hasTranslucency ? '' : 'uniform float4 lutVal;'}
${backdropUniforms}
${!v.useBlur && v.hasShadow && needsShadow ? 'uniform float shadowAlpha;' : ''}
${v.hasOverdraw && needsShadow ? 'uniform float overdrawInkA;' : ''}
${longLightDecl}
half4 main(float2 local) {
    ${v.hasTranslucency ? 'float4 lut = rowLut.eval(local);' : 'float4 lut = lutVal;'}
    ${shadowFetch}
    ${bgCompute}
    float3 color = lut.rgb + bgRgb * lut.a;
    ${overdrawLine}
    ${longLightApply}
    return half4(saturate(color), 1);
}
`;
  }

  const frostLine = v.hasFrost ? 'bgRgb = mix(bgRgb, tint, frost);' : '';
  const contentLines = v.hasTranslucency
    ? `float fade = fadeLut.eval(local).r;
    float content = ink.a * fade;`
    : 'float content = ink.a;';
  const faceContent = v.hasTranslucency ? 'ink.rgb * fade' : 'ink.rgb';
  const overdrawLine =
    v.hasOverdraw && needsShadow
      ? v.shadowMode === 'black'
        ? 'color *= 1 - shadeA * overdraw * ink.a;'
        : 'color *= 1 + shadowDeltaRgb * overdraw * ink.a;'
      : '';
  const mixAndReturn = v.opaquePaint
    ? `float3 color = ${faceContent} + bgRgb * (1 - content);
    ${overdrawLine}
    ${longLightApply}
    return half4(saturate(color), 1);`
    : `float weight = paintAlpha * (1 - content);
    float alpha = content + weight;
    float3 color = (${faceContent} + bgRgb * weight) / max(alpha, epsilon);
    ${overdrawLine}
    ${longLightApply}
    float outAlpha = saturate(alpha);
    return half4(saturate(color) * outAlpha, outAlpha);`;

  return `
uniform shader layer;
${backdropShader}
${needsShadow ? 'uniform shader shadow;' : ''}
${v.longLight ? 'uniform shader hl;' : ''}
${v.hasTranslucency ? 'uniform shader fadeLut;' : ''}
${v.opaquePaint ? '' : 'uniform float paintAlpha;'}
${backdropUniforms}
${!v.useBlur && v.hasShadow && needsShadow ? 'uniform float shadowAlpha;' : ''}
${v.hasOverdraw && needsShadow ? 'uniform float overdraw;' : ''}
${v.hasFrost ? 'uniform float3 tint;\nuniform float frost;' : ''}
${v.opaquePaint ? '' : 'const float epsilon = 0.0001;'}
${longLightDecl}
half4 main(float2 local) {
    float4 ink = layer.eval(local);
    ${shadowFetch}
    ${bgCompute}
    ${frostLine}
    ${contentLines}
    ${mixAndReturn}
}
`;
}

export function getGlassGeneralKey(v: GlassGeneralVariant): string {
  return (
    `gg:${Number(v.useField)}${Number(v.useBlur)}${Number(v.blurOpaque)}${Number(v.directInBounds)}` +
    `${Number(v.refract)}${Number(v.spread)}${Number(v.transparent)}${Number(v.clearMask)}` +
    `${shadowModeCode(v.shadowMode)}${Number(v.hasShadow)}${Number(v.hasOverdraw)}${Number(v.hasFrost)}` +
    `${Number(v.hasTranslucency)}${Number(v.outset)}${Number(v.hasDark)}${Number(v.hasShort)}${Number(v.hasLong)}`
  );
}

export function buildGlassGeneralShader(v: GlassGeneralVariant): string {
  const needsFallbackBg = !v.useBlur || !v.blurOpaque;
  const needsRefract = v.useField && v.refract && needsFallbackBg;
  const needsOutset = v.outset && v.hasDark;
  const needsBgShader = needsFallbackBg || v.transparent || needsOutset;
  const useDirectBgMatrix = needsBgShader && v.directInBounds && !needsRefract;
  const needsMultiplier = v.hasShadow && v.shadowMode !== 'none' && (needsFallbackBg || needsOutset);
  const needsShadowShader = v.shadowMode !== 'none' && (needsMultiplier || v.hasOverdraw);
  const needsLightFn = v.hasShort || v.hasLong;
  const needsDarkFn = v.hasDark;

  const constDecls: Array<string> = ['const float epsilon = 0.0001;'];
  if (v.clearMask || needsLightFn || needsDarkFn) {
    constDecls.push(LumaConst);
  }

  const lightFn = needsLightFn
    ? v.clearMask
      ? `
float3 illuminateLight(float3 color, float amount) {
    color.r = mix(color.r, 1.0, amount);
    return color;
}`
      : `
float3 illuminateLight(float3 color, float amount) {
    ${illumination(HighlightVcm)}
    return mix(color, lit, amount);
}`
    : '';

  const darkFn = needsDarkFn
    ? v.clearMask
      ? `
float3 illuminateDark(float3 color, float amount) {
    color.g *= 1 - amount;
    return color;
}`
      : `
float3 illuminateDark(float3 color, float amount) {
    ${illumination(DarklightVcm)}
    return mix(color, lit, amount);
}`
    : '';

  const fieldMaskBlock = v.useField
    ? `
    float4 hl = hlMap.eval(local);
    float mask = hl.a;
    if (ink.a <= 0 && mask <= 0${needsOutset ? ' && hl.r <= 0' : ''}) return half4(0);`
    : `
    float mask = ink.a;
    if (ink.a <= 0) return half4(0);`;

  const shadowBlock = !needsShadowShader
    ? ''
    : v.shadowMode === 'black'
      ? `
    float shadeA = shadow.eval(local).a;${needsMultiplier ? '\n    float multiplier = 1 - shadeA * shadowAlpha;' : ''}`
      : `
    float4 shade = shadow.eval(local);
    float3 shadowDeltaRgb = shade.rgb - shade.a;${needsMultiplier ? '\n    float3 multiplier = 1 + shadowDeltaRgb * shadowAlpha;' : ''}`;

  const directBgExpr = useDirectBgMatrix ? 'background.eval(local)' : 'direct(pBg)';
  const fallbackBgExpr = needsRefract
    ? 'refracted(pBg, field.eval(fieldDelta + local).xyz, fieldDelta + local)'
    : directBgExpr;
  const multiplyFallback = needsMultiplier
    ? 'bg.rgb *= multiplier / max(bg.a, epsilon);'
    : 'bg.rgb /= max(bg.a, epsilon);';

  const bgBlock = v.useBlur
    ? v.blurOpaque
      ? `
    float4 bg = blurred.eval(local);
    bg.rgb /= bg.a;
    ${v.transparent ? '' : 'bg.a = 1;'}`
      : `
    float4 bg = blurred.eval(local);
    if (bg.a > epsilon) {
        bg.rgb /= bg.a;
        ${v.transparent ? '' : 'bg.a = 1;'}
    } else {
        bg = ${fallbackBgExpr};
        ${v.transparent ? '' : 'bg.a = 1;'}
        ${multiplyFallback}
    }`
    : `
    float4 bg = ${fallbackBgExpr};
    ${v.transparent ? '' : 'bg.a = 1;'}
    ${multiplyFallback}`;

  const contentBlock = v.hasTranslucency
    ? `
    float fade = fadeLut.eval(local).r;
    float content = ink.a * fade;`
    : '\n    float content = ink.a;';

  const faceMulContent = v.clearMask
    ? `float3 face = ink.a > 0 ? float3(clearMask * dot(ink.rgb / ink.a, luma), 1, 0) : float3(0);
    float3 color = (face * content + bg.rgb * weight) / max(alpha, epsilon);`
    : `float3 color = (${v.hasTranslucency ? 'ink.rgb * fade' : 'ink.rgb'} + bg.rgb * weight) / max(alpha, epsilon);`;

  const overdrawLine =
    v.hasOverdraw && needsShadowShader
      ? v.shadowMode === 'black'
        ? 'color *= 1 - shadeA * overdraw * ink.a;'
        : 'color *= 1 + shadowDeltaRgb * overdraw * ink.a;'
      : '';

  const litLines: Array<string> = [];
  if (v.hasDark && !needsOutset) {
    litLines.push('color = illuminateDark(color, hl.r);');
  }
  if (v.hasShort) {
    litLines.push('color = illuminateLight(color, hl.g);');
  }
  if (v.hasLong) {
    litLines.push('color = illuminateLight(color, hl.b);');
  }
  if (needsOutset) {
    litLines.push(`if (hl.r > 0) {
        float3 dark = illuminateDark(${directBgExpr}.rgb${needsMultiplier ? ' * multiplier' : ''}, 1);
        float extra = hl.r * (1 - alpha);
        color = (color * alpha + dark * extra) / max(alpha + extra, epsilon);
        alpha += extra;
    }`);
  }

  const transparentTail = v.transparent
    ? `
    if (weight > 0) {
        float4 dst = ${useDirectBgMatrix ? 'background.eval(local)' : 'background.eval(pBg)'};
        if (dst.a > 0 && dst.a < 1) {
            float overlap = mask * (1 - content) * min(bg.a / dst.a, (1 - saturate(bg.a)) / (1 - dst.a));
            float remaining = saturate(alpha - dst.a * overlap);
            return half4(clamp(color * alpha - dst.rgb * overlap, 0, remaining), remaining);
        }
    }`
    : '';

  const needsPBg = needsBgShader && !useDirectBgMatrix;

  return `
${needsBgShader ? 'uniform shader background;' : ''}
${needsShadowShader ? 'uniform shader shadow;' : ''}
${v.useField ? 'uniform shader hlMap;' : ''}
${needsRefract ? 'uniform shader field;' : ''}
uniform shader layer;
${v.useBlur ? 'uniform shader blurred;' : ''}
${v.hasTranslucency ? 'uniform shader fadeLut;' : ''}
${needsPBg ? 'uniform float2 bgDelta;\nuniform float2 directLo;\nuniform float2 directHi;' : ''}
${needsRefract ? 'uniform float2 fieldDelta;' : ''}
${needsMultiplier ? 'uniform float shadowAlpha;' : ''}
${v.hasOverdraw && needsShadowShader ? 'uniform float overdraw;' : ''}
${
  needsRefract
    ? `uniform float2 rayLo;
uniform float2 rayHi;
uniform float strength;
uniform float heightPx;
uniform float invHeightPx;
uniform float saturationPx;
${v.spread ? 'uniform float spread;' : ''}`
    : ''
}
${v.hasFrost ? 'uniform float3 tint;\nuniform float frost;' : ''}
${v.clearMask ? 'uniform float clearMask;' : ''}
${constDecls.join('\n')}
${needsPBg ? DirectHelper : ''}
${needsRefract ? refractionHelpers(v.spread) : ''}
${lightFn}
${darkFn}
half4 main(float2 local) {
    float4 ink = layer.eval(local);
    ${fieldMaskBlock}
    ${needsPBg ? 'float2 pBg = bgDelta + local;' : ''}
    ${shadowBlock}
    ${bgBlock}
    ${v.hasFrost ? 'bg.rgb = mix(bg.rgb, tint, frost);' : ''}${contentBlock}
    float weight = mask * bg.a * (1 - content);
    float alpha = content + weight;
    ${faceMulContent}
    ${overdrawLine}
    ${litLines.join('\n    ')}
    ${transparentTail}
    float outAlpha = saturate(alpha);
    return half4(saturate(color) * outAlpha, outAlpha);
}
`;
}
