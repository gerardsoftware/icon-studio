import type { CanvasKit, ImageFilter } from '@open-pencil/canvaskit';
import type { Keep } from './svg-drawing.ts';

// W3C Compositing and Blending §10. Only these fixed expressions enter SkSL.
const Modes = new Map([
  ['normal', 's'],
  ['multiply', 'b * s'],
  ['screen', 'b + s - b * s'],
  ['overlay', 'hardLight(s, b)'],
  ['darken', 'min(b, s)'],
  ['lighten', 'max(b, s)'],
  ['color-dodge', 'dodge(b, s)'],
  ['color-burn', '1 - dodge(1 - b, 1 - s)'],
  ['hard-light', 'hardLight(b, s)'],
  ['soft-light', 'softLight(b, s)'],
  ['difference', 'abs(b - s)'],
  ['exclusion', 'b + s - 2 * b * s'],
  ['hue', 'setLum(setSat(s, sat(b)), lum(b))'],
  ['saturation', 'setLum(setSat(b, sat(s)), lum(b))'],
  ['color', 'setLum(s, lum(b))'],
  ['luminosity', 'setLum(b, lum(s))'],
]);

const Functions = `
  uniform shader foreground;
  uniform shader background;
  float3 hardLight(float3 b, float3 s) {
    return mix(2*b*s, 1 - 2*(1-b)*(1-s), step(float3(0.5), s));
  }
  float3 softLight(float3 b, float3 s) {
    float3 d = mix(((16*b - 12)*b + 4)*b, sqrt(b), step(float3(0.25), b));
    return b + (2*s - 1) * mix(b*(1-b), d-b, step(float3(0.5), s));
  }
  float3 dodge(float3 b, float3 s) {
    return saturate(b / max(1-s, float3(1e-8)));
  }
  float low(float3 c) { return min(c.r, min(c.g, c.b)); }
  float high(float3 c) { return max(c.r, max(c.g, c.b)); }
  float sat(float3 c) { return high(c) - low(c); }
  float lum(float3 c) { return dot(c, float3(0.30, 0.59, 0.11)); }
  float3 setSat(float3 c, float amount) {
    return (c - low(c)) * (amount / max(sat(c), 1e-8));
  }
  float3 setLum(float3 c, float target) {
    c += target - lum(c);
    float lo = low(c), hi = high(c);
    if (lo < 0) return target + (c-target) * (target / (target-lo));
    if (hi > 1) return target + (c-target) * ((1-target) / (hi-target));
    return c;
  }`;

// Separate image filters quantize linear intermediates to 8 bits on the
// software backend. Convert, blend and convert back in one pass to retain dark colors.
export function linearBlend(
  ck: CanvasKit,
  keep: Keep,
  mode = 'normal',
  background: ImageFilter | null,
  foreground: ImageFilter | null,
) {
  const expression = Modes.get(mode);
  if (!expression && mode !== 'plus-lighter') {
    throw new Error(`Unsupported SVG blend mode: ${mode}`);
  }
  const composite = expression
    ? `float alpha = src.a + dst.a - src.a * dst.a;
       float3 rgb = (1-dst.a)*src.a*s + (1-src.a)*dst.a*b + src.a*dst.a*(${expression});`
    : `float alpha = saturate(src.a + dst.a);
       float3 rgb = saturate(src.a*s + dst.a*b);`;
  const effect = ck.RuntimeEffect.Make(`${Functions}
    half4 main(float2 p) {
      float4 src = foreground.eval(p), dst = background.eval(p);
      if (src.a == 0) return dst;
      if (dst.a == 0) return src;
      float3 s = toLinearSrgb(saturate(src.rgb / src.a));
      float3 b = toLinearSrgb(saturate(dst.rgb / dst.a));
      ${composite}
      return half4(fromLinearSrgb(saturate(rgb / alpha)) * alpha, alpha);
    }`);
  if (!effect) {
    throw new Error('Cannot compile SVG linear blend');
  }
  const result = ck.ImageFilter.MakeRuntimeShaderWithInputs(keep(effect), [], { foreground, background }, 0);
  if (!result) {
    throw new Error('Cannot bind SVG linear blend inputs');
  }
  return keep(result);
}
