// Pixel operations for the glass renderer: surfaces, colors, Canvas 2D compositing, blur and signed distance
// fields. Follows Liquid Composer 2.1.0 (`src/engine`), MIT License, Copyright (c) 2026 Eddu
// (see THIRD_PARTY_NOTICES.md). Pixel loops index typed arrays directly for speed.

import type { BlendMode } from '#recipe/schema';
import { gradientLine } from './gradient.ts';
import type { LinearGradient } from './gradient.ts';

/** Straight (not premultiplied) 8-bit RGBA, row-major, y down. */
export interface PixelBuffer {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

/** Premultiplied RGBA from 0 to 1, row-major, y down. Every drawing operation works on surfaces. */
export interface Surface {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

/** Straight RGBA from 0 to 1. */
export type Rgba = readonly [number, number, number, number];

/** Integer pixel bounds: `x0`, `y0` inclusive and `x1`, `y1` exclusive. */
export interface PixelRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

/** Where a drawn surface lands, in destination pixels. */
export interface Placement {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function createSurface(width: number, height: number = width): Surface {
  return { width, height, data: new Float32Array(width * height * 4) };
}

export function cloneSurface(surface: Surface): Surface {
  return { width: surface.width, height: surface.height, data: surface.data.slice() };
}

export function getFullRect(surface: Surface): PixelRect {
  return { x0: 0, y0: 0, x1: surface.width, y1: surface.height };
}

export function surfaceFromPixels(pixels: PixelBuffer): Surface {
  const surface = createSurface(pixels.width, pixels.height);
  const source = pixels.data;
  const target = surface.data;
  const inv255 = 1 / 255;
  for (let index = 0; index < target.length; index += 4) {
    const aByte = source[index + 3] ?? 0;
    if (aByte === 0) {
      continue;
    }
    if (aByte === 255) {
      target[index] = (source[index] ?? 0) * inv255;
      target[index + 1] = (source[index + 1] ?? 0) * inv255;
      target[index + 2] = (source[index + 2] ?? 0) * inv255;
      target[index + 3] = 1;
      continue;
    }
    const alpha = aByte * inv255;
    const scale = alpha * inv255;
    target[index] = (source[index] ?? 0) * scale;
    target[index + 1] = (source[index + 1] ?? 0) * scale;
    target[index + 2] = (source[index + 2] ?? 0) * scale;
    target[index + 3] = alpha;
  }
  return surface;
}

export function findSurfaceInk(surface: Surface): PixelRect {
  let x0 = surface.width;
  let y0 = surface.height;
  let x1 = 0;
  let y1 = 0;
  for (let y = 0; y < surface.height; y++) {
    const row = y * surface.width;
    for (let x = 0; x < surface.width; x++) {
      if ((surface.data[(row + x) * 4 + 3] ?? 0) > 0) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x + 1);
        y1 = Math.max(y1, y + 1);
      }
    }
  }
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };
}

export function surfaceToPixels(surface: Surface): PixelBuffer {
  const source = surface.data;
  const data = new Uint8ClampedArray(source.length);
  for (let index = 0; index < source.length; index += 4) {
    const alpha = clamp01(source[index + 3] ?? 0);
    if (alpha <= 0) {
      continue;
    }
    data[index] = Math.round(clamp01((source[index] ?? 0) / alpha) * 255);
    data[index + 1] = Math.round(clamp01((source[index + 1] ?? 0) / alpha) * 255);
    data[index + 2] = Math.round(clamp01((source[index + 2] ?? 0) / alpha) * 255);
    data[index + 3] = Math.round(alpha * 255);
  }
  return { width: surface.width, height: surface.height, data };
}

export function clamp01(value: number) {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

// ── Colors ──

/** Rec. 709 luma weights, as Liquid Composer uses them everywhere. */
export const Luma = { red: 0.2126, green: 0.7152, blue: 0.0722 } as const;

export function getLuma(red: number, green: number, blue: number) {
  return Luma.red * red + Luma.green * green + Luma.blue * blue;
}

/** HSL lightness of a color from 0 to 1. */
export function getHslLightness(red: number, green: number, blue: number) {
  return (Math.max(red, green, blue) + Math.min(red, green, blue)) / 2;
}

const HexColor = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const HslColor = /^hsla?\(\s*([-\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%(?:[\s,/]+([\d.]+)(%?))?\s*\)$/i;

/** Parses the CSS colors Liquid Composer writes: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` and `hsl()`. */
export function parseColor(css: string): Rgba {
  const value = css.trim();
  const hex = HexColor.exec(value)?.[1];
  if (hex !== undefined) {
    const digits = hex.length <= 4 ? hex.replaceAll(/./g, '$&$&') : hex;
    const channel = (offset: number) => Number.parseInt(digits.slice(offset, offset + 2), 16) / 255;
    return [channel(0), channel(2), channel(4), digits.length === 8 ? channel(6) : 1];
  }
  const hsl = HslColor.exec(value);
  if (hsl) {
    const [, hue = '0', saturation = '0', lightness = '0', alpha, percent] = hsl;
    const [red, green, blue] = hslToRgb(Number(hue), Number(saturation) / 100, Number(lightness) / 100);
    const opacity = alpha === undefined ? 1 : Number(alpha) / (percent ? 100 : 1);
    return [red, green, blue, clamp01(opacity)];
  }
  throw new Error(`Unsupported color "${css}"`);
}

function hslToRgb(hue: number, saturation: number, lightness: number): readonly [number, number, number] {
  const chroma = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number) => {
    const k = (offset + hue / 30) % 12;
    return lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)];
}

// ── Fills ──

export function fillSolid(surface: Surface, color: string) {
  const [red, green, blue, alpha] = parseColor(color);
  const data = surface.data;
  for (let index = 0; index < data.length; index += 4) {
    data[index] = red * alpha;
    data[index + 1] = green * alpha;
    data[index + 2] = blue * alpha;
    data[index + 3] = alpha;
  }
}

/** Project pixel centers onto the gradient in the layer's square canvas. Traverse each row
 * in increasing offset order to find each color interval just once, including hard stops. */
export function fillLinearGradient(surface: Surface, gradient: LinearGradient, canvas: Placement) {
  const stops = gradient.stops
    .map(({ offset, color }) => {
      const [r, g, b, a] = parseColor(color);
      return { offset, r: r * a, g: g * a, b: b * a, a };
    })
    .toSorted((a, b) => a.offset - b.offset);
  const first = stops[0];
  if (!first || !canvas.width) {
    return;
  }
  const { start, stop } = gradientLine(gradient.angle);
  const dx = stop.x - start.x;
  const dy = stop.y - start.y;
  const divisor = canvas.width * (dx * dx + dy * dy);
  const step = Math.abs(dx) / divisor;
  const { width, height, data } = surface;
  const firstX = dx < 0 ? width - 1 : 0;
  const stride = dx < 0 ? -4 : 4;
  const xOffset = (firstX + 0.5 - canvas.x - canvas.width / 2) * dx;
  // Axis-aligned fills only need one interpolated row or column.
  const columns = dx === 0 ? 1 : width;
  for (let y = 0; y < height; y++) {
    if (dy === 0 && y > 0) {
      data.copyWithin(y * width * 4, 0, width * 4);
      continue;
    }
    const row = 0.5 + (xOffset + (y + 0.5 - canvas.y - canvas.height / 2) * dy) / divisor;
    let index = (y * width + firstX) * 4;
    let lower = first;
    let next = 0;
    let upper = stops[next];
    for (let x = 0; x < columns; x++) {
      const t = row + x * step;
      while (upper && t >= upper.offset) {
        lower = upper;
        upper = stops[++next];
      }
      const end = upper ?? lower;
      const mix = end === lower ? 0 : (t - lower.offset) / (end.offset - lower.offset);
      data[index] = lower.r + (end.r - lower.r) * mix;
      data[index + 1] = lower.g + (end.g - lower.g) * mix;
      data[index + 2] = lower.b + (end.b - lower.b) * mix;
      data[index + 3] = lower.a + (end.a - lower.a) * mix;
      index += stride;
    }
    if (dx === 0) {
      const start = index - 4;
      const end = start + width * 4;
      for (; index < end; index += 4) {
        data[index] = data[start] ?? 0;
        data[index + 1] = data[start + 1] ?? 0;
        data[index + 2] = data[start + 2] ?? 0;
        data[index + 3] = data[start + 3] ?? 0;
      }
    }
  }
}

// ── Compositing ──

/** Canvas 2D `globalCompositeOperation` values the renderer uses, plus every recipe blend mode. */
export type CompositeOperation =
  | BlendMode
  | 'destination-in'
  | 'destination-out'
  | 'source-atop'
  | 'source-in'
  | 'copy';

type SeparableBlend = (backdrop: number, source: number) => number;

const SeparableBlends: Partial<Record<BlendMode, SeparableBlend>> = {
  normal: (_backdrop, source) => source,
  multiply: (backdrop, source) => backdrop * source,
  screen,
  overlay: (backdrop, source) => hardLight(source, backdrop),
  darken: Math.min,
  lighten: Math.max,
  'color-dodge': (backdrop, source) => {
    if (backdrop <= 0) {
      return 0;
    }
    return source >= 1 ? 1 : Math.min(1, backdrop / (1 - source));
  },
  'color-burn': (backdrop, source) => {
    if (backdrop >= 1) {
      return 1;
    }
    return source <= 0 ? 0 : 1 - Math.min(1, (1 - backdrop) / source);
  },
  'hard-light': hardLight,
  'soft-light': (backdrop, source) => {
    if (source <= 0.5) {
      return backdrop - (1 - 2 * source) * backdrop * (1 - backdrop);
    }
    const lifted = backdrop <= 0.25 ? ((16 * backdrop - 12) * backdrop + 4) * backdrop : Math.sqrt(backdrop);
    return backdrop + (2 * source - 1) * (lifted - backdrop);
  },
  difference: (backdrop, source) => Math.abs(backdrop - source),
  exclusion: (backdrop, source) => backdrop + source - 2 * backdrop * source,
};

function screen(backdrop: number, source: number) {
  return backdrop + source - backdrop * source;
}

function hardLight(backdrop: number, source: number) {
  return source <= 0.5 ? backdrop * 2 * source : screen(backdrop, 2 * source - 1);
}

const NonSeparableModes = ['hue', 'saturation', 'color', 'luminosity'] as const;
type NonSeparableMode = (typeof NonSeparableModes)[number];

function isNonSeparableMode(operation: string): operation is NonSeparableMode {
  return NonSeparableModes.some((mode) => mode === operation);
}

/**
 * Composites `source` over `target` (same size) with a Canvas 2D operation and global alpha. Blend modes use the
 * W3C Compositing formulas with source-over. Optional `rect` restricts work when `source` is transparent outside it.
 */
export function composite(
  target: Surface,
  source: Surface,
  operation: CompositeOperation,
  alpha = 1,
  rect?: PixelRect,
) {
  if (alpha <= 0 && operation !== 'copy' && operation !== 'destination-in' && operation !== 'source-in') {
    return;
  }
  const dst = target.data;
  const src = source.data;
  const width = target.width;
  const x0 = rect ? Math.max(0, rect.x0) : 0;
  const y0 = rect ? Math.max(0, rect.y0) : 0;
  const x1 = rect ? Math.min(width, rect.x1) : width;
  const y1 = rect ? Math.min(target.height, rect.y1) : target.height;
  if (x1 <= x0 || y1 <= y0) {
    return;
  }
  const fullSpan = x0 === 0 && x1 === width;

  if (operation === 'normal') {
    for (let y = y0; y < y1; y++) {
      let index = (y * width + x0) * 4;
      const end = (y * width + x1) * 4;
      for (; index < end; index += 4) {
        const as = (src[index + 3] ?? 0) * alpha;
        if (as <= 0) {
          continue;
        }
        const inv = 1 - as;
        dst[index] = (src[index] ?? 0) * alpha + (dst[index] ?? 0) * inv;
        dst[index + 1] = (src[index + 1] ?? 0) * alpha + (dst[index + 1] ?? 0) * inv;
        dst[index + 2] = (src[index + 2] ?? 0) * alpha + (dst[index + 2] ?? 0) * inv;
        dst[index + 3] = as + (dst[index + 3] ?? 0) * inv;
      }
    }
    return;
  }

  if (operation === 'multiply') {
    for (let y = y0; y < y1; y++) {
      let index = (y * width + x0) * 4;
      const end = (y * width + x1) * 4;
      for (; index < end; index += 4) {
        const as = (src[index + 3] ?? 0) * alpha;
        if (as <= 0) {
          continue;
        }
        const ab = dst[index + 3] ?? 0;
        const invAs = 1 - as;
        if (ab <= 0) {
          dst[index] = (src[index] ?? 0) * alpha;
          dst[index + 1] = (src[index + 1] ?? 0) * alpha;
          dst[index + 2] = (src[index + 2] ?? 0) * alpha;
          dst[index + 3] = as;
          continue;
        }
        const cs0 = (src[index] ?? 0) * alpha;
        const cs1 = (src[index + 1] ?? 0) * alpha;
        const cs2 = (src[index + 2] ?? 0) * alpha;
        const cb0 = dst[index] ?? 0;
        const cb1 = dst[index + 1] ?? 0;
        const cb2 = dst[index + 2] ?? 0;
        const invAb = 1 - ab;
        dst[index] = cs0 * invAb + cb0 * invAs + cs0 * cb0;
        dst[index + 1] = cs1 * invAb + cb1 * invAs + cs1 * cb1;
        dst[index + 2] = cs2 * invAb + cb2 * invAs + cs2 * cb2;
        dst[index + 3] = as + ab * invAs;
      }
    }
    return;
  }

  if (operation === 'source-atop') {
    for (let y = y0; y < y1; y++) {
      let index = (y * width + x0) * 4;
      const end = (y * width + x1) * 4;
      for (; index < end; index += 4) {
        const ab = dst[index + 3] ?? 0;
        if (ab <= 0) {
          continue;
        }
        const as = (src[index + 3] ?? 0) * alpha;
        const invAs = 1 - as;
        const factor = alpha * ab;
        dst[index] = (src[index] ?? 0) * factor + (dst[index] ?? 0) * invAs;
        dst[index + 1] = (src[index + 1] ?? 0) * factor + (dst[index + 1] ?? 0) * invAs;
        dst[index + 2] = (src[index + 2] ?? 0) * factor + (dst[index + 2] ?? 0) * invAs;
      }
    }
    return;
  }

  if (operation === 'destination-in') {
    const start = fullSpan ? y0 * width * 4 : 0;
    const limit = fullSpan ? y1 * width * 4 : dst.length;
    if (fullSpan) {
      for (let index = start; index < limit; index += 4) {
        const as = (src[index + 3] ?? 0) * alpha;
        dst[index] = (dst[index] ?? 0) * as;
        dst[index + 1] = (dst[index + 1] ?? 0) * as;
        dst[index + 2] = (dst[index + 2] ?? 0) * as;
        dst[index + 3] = (dst[index + 3] ?? 0) * as;
      }
      return;
    }
    for (let y = 0; y < target.height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const as = x >= x0 && x < x1 && y >= y0 && y < y1 ? (src[index + 3] ?? 0) * alpha : 0;
        dst[index] = (dst[index] ?? 0) * as;
        dst[index + 1] = (dst[index + 1] ?? 0) * as;
        dst[index + 2] = (dst[index + 2] ?? 0) * as;
        dst[index + 3] = (dst[index + 3] ?? 0) * as;
      }
    }
    return;
  }

  if (operation === 'destination-out') {
    for (let y = y0; y < y1; y++) {
      let index = (y * width + x0) * 4;
      const end = (y * width + x1) * 4;
      for (; index < end; index += 4) {
        const factor = 1 - (src[index + 3] ?? 0) * alpha;
        dst[index] = (dst[index] ?? 0) * factor;
        dst[index + 1] = (dst[index + 1] ?? 0) * factor;
        dst[index + 2] = (dst[index + 2] ?? 0) * factor;
        dst[index + 3] = (dst[index + 3] ?? 0) * factor;
      }
    }
    return;
  }

  if (operation === 'copy') {
    for (let index = 0; index < dst.length; index += 4) {
      dst[index] = (src[index] ?? 0) * alpha;
      dst[index + 1] = (src[index + 1] ?? 0) * alpha;
      dst[index + 2] = (src[index + 2] ?? 0) * alpha;
      dst[index + 3] = (src[index + 3] ?? 0) * alpha;
    }
    return;
  }

  if (operation === 'source-in') {
    for (let index = 0; index < dst.length; index += 4) {
      const factor = alpha * (dst[index + 3] ?? 0);
      dst[index] = (src[index] ?? 0) * factor;
      dst[index + 1] = (src[index + 1] ?? 0) * factor;
      dst[index + 2] = (src[index + 2] ?? 0) * factor;
      dst[index + 3] = (src[index + 3] ?? 0) * factor;
    }
    return;
  }

  if (operation === 'plus-lighter') {
    for (let y = y0; y < y1; y++) {
      let index = (y * width + x0) * 4;
      const end = (y * width + x1) * 4;
      for (; index < end; index += 4) {
        const as = (src[index + 3] ?? 0) * alpha;
        if (as <= 0) {
          continue;
        }
        dst[index] = Math.min(1, (dst[index] ?? 0) + (src[index] ?? 0) * alpha);
        dst[index + 1] = Math.min(1, (dst[index + 1] ?? 0) + (src[index + 1] ?? 0) * alpha);
        dst[index + 2] = Math.min(1, (dst[index + 2] ?? 0) + (src[index + 2] ?? 0) * alpha);
        dst[index + 3] = Math.min(1, (dst[index + 3] ?? 0) + as);
      }
    }
    return;
  }

  const blend = isBlendMode(operation) ? SeparableBlends[operation] : undefined;
  const nonSeparable = !blend && isNonSeparableMode(operation) ? operation : undefined;
  const backdrop = new Float32Array(3);
  const top = new Float32Array(3);
  const mixed = new Float32Array(3);

  for (let y = y0; y < y1; y++) {
    let index = (y * width + x0) * 4;
    const end = (y * width + x1) * 4;
    for (; index < end; index += 4) {
      const as = (src[index + 3] ?? 0) * alpha;
      if (as <= 0) {
        continue;
      }
      const ab = dst[index + 3] ?? 0;
      if (ab <= 0) {
        dst[index] = (src[index] ?? 0) * alpha;
        dst[index + 1] = (src[index + 1] ?? 0) * alpha;
        dst[index + 2] = (src[index + 2] ?? 0) * alpha;
        dst[index + 3] = as;
        continue;
      }
      const cs0 = (src[index] ?? 0) * alpha;
      const cs1 = (src[index + 1] ?? 0) * alpha;
      const cs2 = (src[index + 2] ?? 0) * alpha;
      const cb0 = dst[index] ?? 0;
      const cb1 = dst[index + 1] ?? 0;
      const cb2 = dst[index + 2] ?? 0;
      let m0 = 0;
      let m1 = 0;
      let m2 = 0;
      if (blend) {
        m0 = blend(cb0 / ab, cs0 / as);
        m1 = blend(cb1 / ab, cs1 / as);
        m2 = blend(cb2 / ab, cs2 / as);
      } else if (nonSeparable) {
        backdrop[0] = cb0 / ab;
        backdrop[1] = cb1 / ab;
        backdrop[2] = cb2 / ab;
        top[0] = cs0 / as;
        top[1] = cs1 / as;
        top[2] = cs2 / as;
        blendNonSeparable(nonSeparable, backdrop, top, mixed);
        m0 = mixed[0] ?? 0;
        m1 = mixed[1] ?? 0;
        m2 = mixed[2] ?? 0;
      }
      const invAb = 1 - ab;
      const invAs = 1 - as;
      const asAb = as * ab;
      dst[index] = cs0 * invAb + cb0 * invAs + asAb * m0;
      dst[index + 1] = cs1 * invAb + cb1 * invAs + asAb * m1;
      dst[index + 2] = cs2 * invAb + cb2 * invAs + asAb * m2;
      dst[index + 3] = as + ab * invAs;
    }
  }
}

function isBlendMode(operation: CompositeOperation): operation is BlendMode {
  return !['destination-in', 'destination-out', 'source-atop', 'source-in', 'copy'].includes(operation);
}

function blendNonSeparable(mode: NonSeparableMode, backdrop: Float32Array, source: Float32Array, out: Float32Array) {
  switch (mode) {
    case 'hue': {
      setSaturation(source, getSaturation(backdrop), out);
      setLuminosity(out, getLuma3(backdrop), out);
      return;
    }
    case 'saturation': {
      setSaturation(backdrop, getSaturation(source), out);
      setLuminosity(out, getLuma3(backdrop), out);
      return;
    }
    case 'color': {
      setLuminosity(source, getLuma3(backdrop), out);
      return;
    }
    case 'luminosity': {
      setLuminosity(backdrop, getLuma3(source), out);
      return;
    }
  }
}

// The W3C non-separable blend modes use the BT.601 luma weights.
function getLuma3(color: Float32Array) {
  return 0.3 * (color[0] ?? 0) + 0.59 * (color[1] ?? 0) + 0.11 * (color[2] ?? 0);
}

function getSaturation(color: Float32Array) {
  return Math.max(color[0] ?? 0, color[1] ?? 0, color[2] ?? 0) - Math.min(color[0] ?? 0, color[1] ?? 0, color[2] ?? 0);
}

function setLuminosity(color: Float32Array, luma: number, out: Float32Array) {
  const delta = luma - getLuma3(color);
  for (let channel = 0; channel < 3; channel++) {
    out[channel] = (color[channel] ?? 0) + delta;
  }
  const lum = getLuma3(out);
  const low = Math.min(out[0] ?? 0, out[1] ?? 0, out[2] ?? 0);
  const high = Math.max(out[0] ?? 0, out[1] ?? 0, out[2] ?? 0);
  for (let channel = 0; channel < 3; channel++) {
    const value = out[channel] ?? 0;
    if (low < 0) {
      out[channel] = lum + ((value - lum) * lum) / (lum - low);
    } else if (high > 1) {
      out[channel] = lum + ((value - lum) * (1 - lum)) / (high - lum);
    }
  }
}

function setSaturation(color: Float32Array, saturation: number, out: Float32Array) {
  const values = [0, 1, 2].map((channel) => ({ channel, value: color[channel] ?? 0 }));
  const [min, mid, max] = values.toSorted((a, b) => a.value - b.value);
  if (!min || !mid || !max) {
    return;
  }
  const range = max.value - min.value;
  const midValue = range > 0 ? ((mid.value - min.value) * saturation) / range : 0;
  out[max.channel] = range > 0 ? saturation : 0;
  out[mid.channel] = midValue;
  out[min.channel] = 0;
}

/**
 * Draws `source` into a new `width` × `height` surface at `placement`, scaled with bilinear filtering like
 * Canvas 2D `drawImage`. Pixels outside the source are transparent.
 */
export function placeSurface(
  source: Surface,
  width: number,
  height: number,
  placement: Placement,
  ink?: PixelRect,
): Surface {
  const target = createSurface(width, height);
  const srcWidth = source.width;
  const srcHeight = source.height;
  const srcData = source.data;
  const dstData = target.data;
  const scaleX = srcWidth / placement.width;
  const scaleY = srcHeight / placement.height;
  if (ink && (ink.x1 <= ink.x0 || ink.y1 <= ink.y0)) {
    return target;
  }
  // Bilinear sampling can include a neighboring texel just outside the ink.
  const leftEdge = ink ? placement.x + (ink.x0 - 1) / scaleX : placement.x;
  const topEdge = ink ? placement.y + (ink.y0 - 1) / scaleY : placement.y;
  const rightEdge = ink ? placement.x + (ink.x1 + 1) / scaleX : placement.x + placement.width;
  const bottomEdge = ink ? placement.y + (ink.y1 + 1) / scaleY : placement.y + placement.height;
  const x0 = Math.max(0, Math.floor(placement.x), Math.floor(leftEdge));
  const y0 = Math.max(0, Math.floor(placement.y), Math.floor(topEdge));
  const x1 = Math.min(width, Math.ceil(placement.x + placement.width), Math.ceil(rightEdge));
  const y1 = Math.min(height, Math.ceil(placement.y + placement.height), Math.ceil(bottomEdge));
  for (let y = y0; y < y1; y++) {
    const sy = (y + 0.5 - placement.y) * scaleY - 0.5;
    const top = Math.floor(sy);
    const fy = sy - top;
    const wy0 = 1 - fy;
    const row0Valid = top >= 0 && top < srcHeight;
    const row1Valid = top + 1 >= 0 && top + 1 < srcHeight;
    if (!row0Valid && !row1Valid) {
      continue;
    }
    const row0Offset = top * srcWidth;
    const row1Offset = (top + 1) * srcWidth;
    const dstRow = y * width;
    for (let x = x0; x < x1; x++) {
      const sx = (x + 0.5 - placement.x) * scaleX - 0.5;
      const left = Math.floor(sx);
      const fx = sx - left;
      const wx0 = 1 - fx;
      const col0Valid = left >= 0 && left < srcWidth;
      const col1Valid = left + 1 >= 0 && left + 1 < srcWidth;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      if (row0Valid) {
        if (col0Valid) {
          const w = wx0 * wy0;
          const idx = (row0Offset + left) * 4;
          r += (srcData[idx] ?? 0) * w;
          g += (srcData[idx + 1] ?? 0) * w;
          b += (srcData[idx + 2] ?? 0) * w;
          a += (srcData[idx + 3] ?? 0) * w;
        }
        if (col1Valid) {
          const w = fx * wy0;
          const idx = (row0Offset + left + 1) * 4;
          r += (srcData[idx] ?? 0) * w;
          g += (srcData[idx + 1] ?? 0) * w;
          b += (srcData[idx + 2] ?? 0) * w;
          a += (srcData[idx + 3] ?? 0) * w;
        }
      }
      if (row1Valid) {
        if (col0Valid) {
          const w = wx0 * fy;
          const idx = (row1Offset + left) * 4;
          r += (srcData[idx] ?? 0) * w;
          g += (srcData[idx + 1] ?? 0) * w;
          b += (srcData[idx + 2] ?? 0) * w;
          a += (srcData[idx + 3] ?? 0) * w;
        }
        if (col1Valid) {
          const w = fx * fy;
          const idx = (row1Offset + left + 1) * 4;
          r += (srcData[idx] ?? 0) * w;
          g += (srcData[idx + 1] ?? 0) * w;
          b += (srcData[idx + 2] ?? 0) * w;
          a += (srcData[idx + 3] ?? 0) * w;
        }
      }
      const dstIdx = (dstRow + x) * 4;
      dstData[dstIdx] = r;
      dstData[dstIdx + 1] = g;
      dstData[dstIdx + 2] = b;
      dstData[dstIdx + 3] = a;
    }
  }
  return target;
}

/** Bilinearly places ONLY the alpha channel of `source` into a `width` × `height` plane. */
export function placeAlphaFromSurface(
  source: Surface,
  width: number,
  height: number,
  placement: Placement,
): Float32Array {
  const target = new Float32Array(width * height);
  const srcWidth = source.width;
  const srcHeight = source.height;
  const srcData = source.data;
  const scaleX = srcWidth / placement.width;
  const scaleY = srcHeight / placement.height;
  const x0 = Math.max(0, Math.floor(placement.x));
  const y0 = Math.max(0, Math.floor(placement.y));
  const x1 = Math.min(width, Math.ceil(placement.x + placement.width));
  const y1 = Math.min(height, Math.ceil(placement.y + placement.height));
  for (let y = y0; y < y1; y++) {
    const sy = (y + 0.5 - placement.y) * scaleY - 0.5;
    const top = Math.floor(sy);
    const fy = sy - top;
    const wy0 = 1 - fy;
    const row0Valid = top >= 0 && top < srcHeight;
    const row1Valid = top + 1 >= 0 && top + 1 < srcHeight;
    if (!row0Valid && !row1Valid) {
      continue;
    }
    const row0Offset = top * srcWidth;
    const row1Offset = (top + 1) * srcWidth;
    const dstRow = y * width;
    for (let x = x0; x < x1; x++) {
      const sx = (x + 0.5 - placement.x) * scaleX - 0.5;
      const left = Math.floor(sx);
      const fx = sx - left;
      const wx0 = 1 - fx;
      const col0Valid = left >= 0 && left < srcWidth;
      const col1Valid = left + 1 >= 0 && left + 1 < srcWidth;
      let a = 0;
      if (row0Valid) {
        if (col0Valid) {
          a += (srcData[(row0Offset + left) * 4 + 3] ?? 0) * wx0 * wy0;
        }
        if (col1Valid) {
          a += (srcData[(row0Offset + left + 1) * 4 + 3] ?? 0) * fx * wy0;
        }
      }
      if (row1Valid) {
        if (col0Valid) {
          a += (srcData[(row1Offset + left) * 4 + 3] ?? 0) * wx0 * fy;
        }
        if (col1Valid) {
          a += (srcData[(row1Offset + left + 1) * 4 + 3] ?? 0) * fx * fy;
        }
      }
      target[dstRow + x] = a;
    }
  }
  return target;
}

export interface PlacedAlphaSurface {
  readonly surface: Surface;
  readonly rect: PixelRect;
}

/**
 * Bilinearly places an alpha-only plane into a new black `width` × `height` surface, restricting work to
 * `srcRect` (the non-zero bounds of `plane`) and returning the destination `rect`.
 */
export function placeAlphaToSurface(
  plane: Float32Array,
  srcSide: number,
  width: number,
  height: number,
  placement: Placement,
  srcRect: PixelRect,
): PlacedAlphaSurface {
  const target = createSurface(width, height);
  if (srcRect.x1 <= srcRect.x0 || srcRect.y1 <= srcRect.y0) {
    return { surface: target, rect: { x0: 0, y0: 0, x1: 0, y1: 0 } };
  }
  const scaleX = srcSide / placement.width;
  const scaleY = srcSide / placement.height;
  const invScaleX = placement.width / srcSide;
  const invScaleY = placement.height / srcSide;
  const x0 = Math.max(0, Math.floor(placement.x + (srcRect.x0 - 1) * invScaleX));
  const y0 = Math.max(0, Math.floor(placement.y + (srcRect.y0 - 1) * invScaleY));
  const x1 = Math.min(width, Math.ceil(placement.x + (srcRect.x1 + 1) * invScaleX));
  const y1 = Math.min(height, Math.ceil(placement.y + (srcRect.y1 + 1) * invScaleY));
  const dstData = target.data;
  for (let y = y0; y < y1; y++) {
    const sy = (y + 0.5 - placement.y) * scaleY - 0.5;
    const top = Math.floor(sy);
    const fy = sy - top;
    const wy0 = 1 - fy;
    const row0Valid = top >= 0 && top < srcSide;
    const row1Valid = top + 1 >= 0 && top + 1 < srcSide;
    if (!row0Valid && !row1Valid) {
      continue;
    }
    const row0Offset = top * srcSide;
    const row1Offset = (top + 1) * srcSide;
    const dstRow = y * width;
    for (let x = x0; x < x1; x++) {
      const sx = (x + 0.5 - placement.x) * scaleX - 0.5;
      const left = Math.floor(sx);
      const fx = sx - left;
      const wx0 = 1 - fx;
      const col0Valid = left >= 0 && left < srcSide;
      const col1Valid = left + 1 >= 0 && left + 1 < srcSide;
      let a = 0;
      if (row0Valid) {
        if (col0Valid) {
          a += (plane[row0Offset + left] ?? 0) * wx0 * wy0;
        }
        if (col1Valid) {
          a += (plane[row0Offset + left + 1] ?? 0) * fx * wy0;
        }
      }
      if (row1Valid) {
        if (col0Valid) {
          a += (plane[row1Offset + left] ?? 0) * wx0 * fy;
        }
        if (col1Valid) {
          a += (plane[row1Offset + left + 1] ?? 0) * fx * fy;
        }
      }
      if (a > 0) {
        dstData[(dstRow + x) * 4 + 3] = a;
      }
    }
  }
  return { surface: target, rect: { x0, y0, x1, y1 } };
}

/** Bilinear sample at texel coordinates with WebGL `CLAMP_TO_EDGE` addressing. */
export function sampleClamped(surface: Surface, x: number, y: number, out: Float32Array) {
  const maxX = surface.width - 1;
  const maxY = surface.height - 1;
  const cx = x < 0 ? 0 : x > maxX ? maxX : x;
  const cy = y < 0 ? 0 : y > maxY ? maxY : y;
  const left = Math.floor(cx);
  const top = Math.floor(cy);
  const right = Math.min(left + 1, maxX);
  const bottom = Math.min(top + 1, maxY);
  const fx = cx - left;
  const fy = cy - top;
  const data = surface.data;
  const i00 = (top * surface.width + left) * 4;
  const i10 = (top * surface.width + right) * 4;
  const i01 = (bottom * surface.width + left) * 4;
  const i11 = (bottom * surface.width + right) * 4;
  for (let channel = 0; channel < 4; channel++) {
    const upper = (data[i00 + channel] ?? 0) * (1 - fx) + (data[i10 + channel] ?? 0) * fx;
    const lower = (data[i01 + channel] ?? 0) * (1 - fx) + (data[i11 + channel] ?? 0) * fx;
    out[channel] = upper * (1 - fy) + lower * fy;
  }
}

// ── Blur ──

// Below this sigma the blur convolves with the exact kernel; above it, three box passes approximate the
// Gaussian closely at constant cost per pixel, as Skia does for Canvas 2D blur filters.
const ExactBlurMaxSigma = 3;
const BoxPasses = 3;

/**
 * Gaussian blur of every channel inside `rect`. Pixels outside `rect` read as transparent and stay unchanged,
 * like a scissored WebGL pass over a cleared texture.
 */
export function blurSurface(surface: Surface, sigma: number, rect: PixelRect = getFullRect(surface)) {
  blurPlanes(surface.data, surface.width, 4, sigma, rect);
}

/** {@link blurSurface} for an interleaved buffer of `channels` planes (fast paths for 1 and 4 channels). */
export function blurPlanes(data: Float32Array, width: number, channels: number, sigma: number, rect: PixelRect) {
  const columns = rect.x1 - rect.x0;
  const rows = rect.y1 - rect.y0;
  if (sigma < 0.5 || columns <= 0 || rows <= 0) {
    return;
  }
  if (channels === 1) {
    blurSinglePlane(data, width, sigma, rect, columns, rows);
    return;
  }
  if (channels === 4) {
    blurFourPlanes(data, width, sigma, rect, columns, rows);
    return;
  }
  const blurLine = createLineBlur(sigma, Math.max(columns, rows));
  const line = new Float64Array(Math.max(columns, rows));
  for (let channel = 0; channel < channels; channel++) {
    for (let y = rect.y0; y < rect.y1; y++) {
      const start = (y * width + rect.x0) * channels + channel;
      for (let x = 0; x < columns; x++) {
        line[x] = data[start + x * channels] ?? 0;
      }
      blurLine(line, columns);
      for (let x = 0; x < columns; x++) {
        data[start + x * channels] = line[x] ?? 0;
      }
    }
    for (let x = rect.x0; x < rect.x1; x++) {
      const start = (rect.y0 * width + x) * channels + channel;
      const stride = width * channels;
      for (let y = 0; y < rows; y++) {
        line[y] = data[start + y * stride] ?? 0;
      }
      blurLine(line, rows);
      for (let y = 0; y < rows; y++) {
        data[start + y * stride] = line[y] ?? 0;
      }
    }
  }
}

function buildGaussianWeights(sigma: number) {
  const radius = Math.ceil(sigma * 3);
  const weights = new Float32Array(radius * 2 + 1);
  let total = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma));
    weights[i] = w;
    total += w;
  }
  for (let i = 0; i < weights.length; i++) {
    weights[i] = (weights[i] ?? 0) / total;
  }
  return { radius, weights };
}

function boxPassSingle(source: Float32Array, target: Float32Array, length: number, boxWidth: number) {
  const radius = (boxWidth - 1) >> 1;
  const inv = 1 / boxWidth;
  let sum = 0;
  const initEnd = radius < length ? radius : length - 1;
  for (let tap = 0; tap <= initEnd; tap++) {
    sum += source[tap] ?? 0;
  }
  for (let i = 0; i < length; i++) {
    target[i] = sum * inv;
    const entering = i + radius + 1;
    const leaving = i - radius;
    if (entering < length) {
      sum += source[entering] ?? 0;
    }
    if (leaving >= 0) {
      sum -= source[leaving] ?? 0;
    }
  }
}

function boxPassFour(source: Float32Array, target: Float32Array, length: number, boxWidth: number) {
  const radius = (boxWidth - 1) >> 1;
  const inv = 1 / boxWidth;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let s3 = 0;
  const initEnd = radius < length ? radius : length - 1;
  for (let tap = 0; tap <= initEnd; tap++) {
    const base = tap * 4;
    s0 += source[base] ?? 0;
    s1 += source[base + 1] ?? 0;
    s2 += source[base + 2] ?? 0;
    s3 += source[base + 3] ?? 0;
  }
  for (let i = 0; i < length; i++) {
    const out = i * 4;
    target[out] = s0 * inv;
    target[out + 1] = s1 * inv;
    target[out + 2] = s2 * inv;
    target[out + 3] = s3 * inv;
    const entering = i + radius + 1;
    const leaving = i - radius;
    if (entering < length) {
      const e = entering * 4;
      s0 += source[e] ?? 0;
      s1 += source[e + 1] ?? 0;
      s2 += source[e + 2] ?? 0;
      s3 += source[e + 3] ?? 0;
    }
    if (leaving >= 0) {
      const l = leaving * 4;
      s0 -= source[l] ?? 0;
      s1 -= source[l + 1] ?? 0;
      s2 -= source[l + 2] ?? 0;
      s3 -= source[l + 3] ?? 0;
    }
  }
}

function blurSinglePlane(
  data: Float32Array,
  width: number,
  sigma: number,
  rect: PixelRect,
  columns: number,
  rows: number,
) {
  const maxLen = Math.max(columns, rows);
  const srcBuf = new Float32Array(maxLen);
  const dstBuf = new Float32Array(maxLen);

  if (sigma <= ExactBlurMaxSigma) {
    const { radius, weights } = buildGaussianWeights(sigma);
    const convolve = (length: number) => {
      for (let i = 0; i < length; i++) {
        let sum = 0;
        const from = i > radius ? i - radius : 0;
        const to = i + radius < length ? i + radius : length - 1;
        const wOffset = radius - i;
        for (let tap = from; tap <= to; tap++) {
          sum += (srcBuf[tap] ?? 0) * (weights[tap + wOffset] ?? 0);
        }
        dstBuf[i] = sum;
      }
    };
    for (let y = rect.y0; y < rect.y1; y++) {
      const start = y * width + rect.x0;
      for (let x = 0; x < columns; x++) {
        srcBuf[x] = data[start + x] ?? 0;
      }
      convolve(columns);
      for (let x = 0; x < columns; x++) {
        data[start + x] = dstBuf[x] ?? 0;
      }
    }
    for (let x = rect.x0; x < rect.x1; x++) {
      let at = rect.y0 * width + x;
      for (let y = 0; y < rows; y++, at += width) {
        srcBuf[y] = data[at] ?? 0;
      }
      convolve(rows);
      at = rect.y0 * width + x;
      for (let y = 0; y < rows; y++, at += width) {
        data[at] = dstBuf[y] ?? 0;
      }
    }
    return;
  }

  const widths = getBoxWidths(sigma);
  const w0 = widths[0] ?? 1;
  const w1 = widths[1] ?? 1;
  const w2 = widths[2] ?? 1;

  for (let y = rect.y0; y < rect.y1; y++) {
    const start = y * width + rect.x0;
    for (let x = 0; x < columns; x++) {
      srcBuf[x] = data[start + x] ?? 0;
    }
    boxPassSingle(srcBuf, dstBuf, columns, w0);
    boxPassSingle(dstBuf, srcBuf, columns, w1);
    boxPassSingle(srcBuf, dstBuf, columns, w2);
    for (let x = 0; x < columns; x++) {
      data[start + x] = dstBuf[x] ?? 0;
    }
  }
  for (let x = rect.x0; x < rect.x1; x++) {
    let at = rect.y0 * width + x;
    for (let y = 0; y < rows; y++, at += width) {
      srcBuf[y] = data[at] ?? 0;
    }
    boxPassSingle(srcBuf, dstBuf, rows, w0);
    boxPassSingle(dstBuf, srcBuf, rows, w1);
    boxPassSingle(srcBuf, dstBuf, rows, w2);
    at = rect.y0 * width + x;
    for (let y = 0; y < rows; y++, at += width) {
      data[at] = dstBuf[y] ?? 0;
    }
  }
}

function blurFourPlanes(
  data: Float32Array,
  width: number,
  sigma: number,
  rect: PixelRect,
  columns: number,
  rows: number,
) {
  const maxLen = Math.max(columns, rows);
  const srcBuf = new Float32Array(maxLen * 4);
  const dstBuf = new Float32Array(maxLen * 4);
  const rowStride = width * 4;

  if (sigma <= ExactBlurMaxSigma) {
    const { radius, weights } = buildGaussianWeights(sigma);
    const convolve = (length: number) => {
      for (let i = 0; i < length; i++) {
        let s0 = 0;
        let s1 = 0;
        let s2 = 0;
        let s3 = 0;
        const from = i > radius ? i - radius : 0;
        const to = i + radius < length ? i + radius : length - 1;
        const wOffset = radius - i;
        for (let tap = from; tap <= to; tap++) {
          const w = weights[tap + wOffset] ?? 0;
          const base = tap * 4;
          s0 += (srcBuf[base] ?? 0) * w;
          s1 += (srcBuf[base + 1] ?? 0) * w;
          s2 += (srcBuf[base + 2] ?? 0) * w;
          s3 += (srcBuf[base + 3] ?? 0) * w;
        }
        const out = i * 4;
        dstBuf[out] = s0;
        dstBuf[out + 1] = s1;
        dstBuf[out + 2] = s2;
        dstBuf[out + 3] = s3;
      }
    };
    for (let y = rect.y0; y < rect.y1; y++) {
      const start = (y * width + rect.x0) * 4;
      const len4 = columns * 4;
      for (let i = 0; i < len4; i++) {
        srcBuf[i] = data[start + i] ?? 0;
      }
      convolve(columns);
      for (let i = 0; i < len4; i++) {
        data[start + i] = dstBuf[i] ?? 0;
      }
    }
    for (let x = rect.x0; x < rect.x1; x++) {
      let at = (rect.y0 * width + x) * 4;
      for (let y = 0; y < rows; y++, at += rowStride) {
        const dst = y * 4;
        srcBuf[dst] = data[at] ?? 0;
        srcBuf[dst + 1] = data[at + 1] ?? 0;
        srcBuf[dst + 2] = data[at + 2] ?? 0;
        srcBuf[dst + 3] = data[at + 3] ?? 0;
      }
      convolve(rows);
      at = (rect.y0 * width + x) * 4;
      for (let y = 0; y < rows; y++, at += rowStride) {
        const src = y * 4;
        data[at] = dstBuf[src] ?? 0;
        data[at + 1] = dstBuf[src + 1] ?? 0;
        data[at + 2] = dstBuf[src + 2] ?? 0;
        data[at + 3] = dstBuf[src + 3] ?? 0;
      }
    }
    return;
  }

  const widths = getBoxWidths(sigma);
  const w0 = widths[0] ?? 1;
  const w1 = widths[1] ?? 1;
  const w2 = widths[2] ?? 1;

  for (let y = rect.y0; y < rect.y1; y++) {
    const start = (y * width + rect.x0) * 4;
    const len4 = columns * 4;
    for (let i = 0; i < len4; i++) {
      srcBuf[i] = data[start + i] ?? 0;
    }
    boxPassFour(srcBuf, dstBuf, columns, w0);
    boxPassFour(dstBuf, srcBuf, columns, w1);
    boxPassFour(srcBuf, dstBuf, columns, w2);
    for (let i = 0; i < len4; i++) {
      data[start + i] = dstBuf[i] ?? 0;
    }
  }
  for (let x = rect.x0; x < rect.x1; x++) {
    let at = (rect.y0 * width + x) * 4;
    for (let y = 0; y < rows; y++, at += rowStride) {
      const dst = y * 4;
      srcBuf[dst] = data[at] ?? 0;
      srcBuf[dst + 1] = data[at + 1] ?? 0;
      srcBuf[dst + 2] = data[at + 2] ?? 0;
      srcBuf[dst + 3] = data[at + 3] ?? 0;
    }
    boxPassFour(srcBuf, dstBuf, rows, w0);
    boxPassFour(dstBuf, srcBuf, rows, w1);
    boxPassFour(srcBuf, dstBuf, rows, w2);
    at = (rect.y0 * width + x) * 4;
    for (let y = 0; y < rows; y++, at += rowStride) {
      const src = y * 4;
      data[at] = dstBuf[src] ?? 0;
      data[at + 1] = dstBuf[src + 1] ?? 0;
      data[at + 2] = dstBuf[src + 2] ?? 0;
      data[at + 3] = dstBuf[src + 3] ?? 0;
    }
  }
}

/** Returns a function that blurs the first `length` values of a line in place, with zeros past both ends. */
function createLineBlur(sigma: number, capacity: number) {
  const scratch = new Float64Array(capacity);
  if (sigma <= ExactBlurMaxSigma) {
    const radius = Math.ceil(sigma * 3);
    const kernel = Array.from({ length: radius * 2 + 1 }, (_, index) =>
      Math.exp(-((index - radius) ** 2) / (2 * sigma * sigma)),
    );
    const total = kernel.reduce((sum, weight) => sum + weight, 0);
    const weights = kernel.map((weight) => weight / total);
    return (line: Float64Array, length: number) => {
      for (let index = 0; index < length; index++) {
        let sum = 0;
        const from = Math.max(0, index - radius);
        const to = Math.min(length - 1, index + radius);
        for (let tap = from; tap <= to; tap++) {
          sum += (line[tap] ?? 0) * (weights[tap - index + radius] ?? 0);
        }
        scratch[index] = sum;
      }
      line.set(scratch.subarray(0, length));
    };
  }
  const widths = getBoxWidths(sigma);
  return (line: Float64Array, length: number) => {
    for (const boxWidth of widths) {
      const radius = (boxWidth - 1) / 2;
      let sum = 0;
      for (let tap = 0; tap <= Math.min(radius, length - 1); tap++) {
        sum += line[tap] ?? 0;
      }
      for (let index = 0; index < length; index++) {
        scratch[index] = sum / boxWidth;
        const entering = index + radius + 1;
        const leaving = index - radius;
        sum += (entering < length ? (line[entering] ?? 0) : 0) - (leaving >= 0 ? (line[leaving] ?? 0) : 0);
      }
      line.set(scratch.subarray(0, length));
    }
  };
}

/** Odd box widths whose three passes match a Gaussian of `sigma` (Kovesi, "Fast Almost-Gaussian Filtering"). */
function getBoxWidths(sigma: number) {
  const ideal = Math.sqrt((12 * sigma * sigma) / BoxPasses + 1);
  const lower = Math.floor(ideal) % 2 === 0 ? Math.floor(ideal) - 1 : Math.floor(ideal);
  const upper = lower + 2;
  const lowerCount = Math.round(
    (12 * sigma * sigma - BoxPasses * lower * lower - 4 * BoxPasses * lower - 3 * BoxPasses) / (-4 * lower - 4),
  );
  return Array.from({ length: BoxPasses }, (_, pass) => (pass < lowerCount ? lower : upper));
}

// ── Signed distance field ──

/** A signed distance field in render pixels, positive inside, with unit outward normals. */
export interface SdfField {
  readonly width: number;
  readonly height: number;
  readonly distance: Float32Array;
  readonly normalX: Float32Array;
  readonly normalY: Float32Array;
}

const Inside = 0.5;
const NormalStep = 2;

/**
 * Builds Liquid Composer's SDF field on a rectangular `width` × `height` coverage `mask`: subpixel seeds on the
 * 0.5 isoline, exact nearest seed (Felzenszwalb–Huttenlocher), signed distances clamped to `reach` texels, and
 * outward normals from central differences at ±2 texels. Outside `rect` the distance is `-reach`.
 */
export function buildSdfFieldRect(
  mask: Float32Array,
  width: number,
  height: number,
  rect: PixelRect,
  reach: number,
  pixelsPerTexel = 1,
): SdfField {
  const total = width * height;
  const signed = buildSignedDistances(mask, width, height, rect, reach);
  const distance = new Float32Array(total).fill(-reach * pixelsPerTexel);
  const normalX = new Float32Array(total);
  const normalY = new Float32Array(total);
  const maxX = width - 1;
  const maxY = height - 1;
  for (let y = rect.y0; y < rect.y1; y++) {
    const rowOffset = y * width;
    const yUp = (y >= NormalStep ? y - NormalStep : 0) * width;
    const yDown = (y + NormalStep <= maxY ? y + NormalStep : maxY) * width;
    for (let x = rect.x0; x < rect.x1; x++) {
      const index = rowOffset + x;
      distance[index] = (signed[index] ?? 0) * pixelsPerTexel;
      const xLeft = x >= NormalStep ? x - NormalStep : 0;
      const xRight = x + NormalStep <= maxX ? x + NormalStep : maxX;
      const gx = (signed[rowOffset + xRight] ?? -reach) - (signed[rowOffset + xLeft] ?? -reach);
      const gy = (signed[yDown + x] ?? -reach) - (signed[yUp + x] ?? -reach);
      if (gx === 0 && gy === 0) {
        continue;
      }
      const lenSq = gx * gx + gy * gy;
      const invLen = lenSq > 1e-8 ? -1 / Math.sqrt(lenSq) : -1e4;
      normalX[index] = gx * invLen;
      normalY[index] = gy * invLen;
    }
  }
  return { width, height, distance, normalX, normalY };
}

/** Signed distances without normals, for effects that use only distance from the edge. */
export function buildSignedDistances(
  mask: Float32Array,
  width: number,
  height: number,
  rect: PixelRect,
  reach: number,
): Float32Array {
  const total = width * height;
  const seeds = findSeedsRect(mask, width, height, rect);
  const nearest = findNearestSeedTexelsRect(seeds.hasSeed, width, height, rect);
  const signed = new Float32Array(total).fill(-reach);
  const reachSq = reach * reach;
  const coarseLimitSq = (reach + 2) * (reach + 2);
  const hasSeed = seeds.hasSeed;
  const seedX = seeds.x;
  const seedY = seeds.y;

  for (let y = rect.y0; y < rect.y1; y++) {
    const rowOffset = y * width;
    const py = y + 0.5;
    for (let x = rect.x0; x < rect.x1; x++) {
      const index = rowOffset + x;
      const side = (mask[index] ?? 0) >= Inside ? 1 : -1;
      const seedTexel = nearest[index] ?? -1;
      if (seedTexel < 0) {
        signed[index] = side * reach;
        continue;
      }
      const centerX = seedTexel % width;
      const centerY = (seedTexel - centerX) / width;
      const cdx = centerX - x;
      const cdy = centerY - y;
      if (cdx * cdx + cdy * cdy > coarseLimitSq) {
        signed[index] = side * reach;
        continue;
      }
      const px = x + 0.5;
      let bestSq = reachSq;
      const sy0 = centerY > 0 ? centerY - 1 : 0;
      const sy1 = centerY + 1 < height ? centerY + 1 : height - 1;
      const sx0 = centerX > 0 ? centerX - 1 : 0;
      const sx1 = centerX + 1 < width ? centerX + 1 : width - 1;
      for (let sy = sy0; sy <= sy1; sy++) {
        const sRow = sy * width;
        for (let sx = sx0; sx <= sx1; sx++) {
          const sIndex = sRow + sx;
          if (!hasSeed[sIndex]) {
            continue;
          }
          const dx = (seedX[sIndex] ?? 0) - px;
          const dy = (seedY[sIndex] ?? 0) - py;
          const dSq = dx * dx + dy * dy;
          if (dSq < bestSq) {
            bestSq = dSq;
          }
        }
      }
      signed[index] = side * (bestSq < reachSq ? Math.sqrt(bestSq) : reach);
    }
  }

  return signed;
}

interface Seeds {
  readonly hasSeed: Uint8Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
}

// Seeds are stored in fixed point, 1/16 texel, as in the shader.
const SeedFixedPoint = 16;

/** The `sdfSeed` shader: a subpixel point on the 0.5 isoline next to each texel where the isoline passes. */
function findSeedsRect(mask: Float32Array, width: number, height: number, rect: PixelRect): Seeds {
  const total = width * height;
  const hasSeed = new Uint8Array(total);
  const seedX = new Float32Array(total);
  const seedY = new Float32Array(total);
  const maxX = width - 1;
  const maxY = height - 1;

  for (let y = rect.y0; y < rect.y1; y++) {
    const rowOffset = y * width;
    const hasUp = y > 0;
    const hasDown = y < maxY;
    const upOffset = (y - 1) * width;
    const downOffset = (y + 1) * width;
    for (let x = rect.x0; x < rect.x1; x++) {
      const index = rowOffset + x;
      const a = mask[index] ?? 0;
      const inside = a >= Inside;
      const aR = x < maxX ? (mask[index + 1] ?? 0) : 0;
      const aL = x > 0 ? (mask[index - 1] ?? 0) : 0;
      const aD = hasDown ? (mask[downOffset + x] ?? 0) : 0;
      const aU = hasUp ? (mask[upOffset + x] ?? 0) : 0;
      const xR = aR >= Inside !== inside;
      const xL = aL >= Inside !== inside;
      const xD = aD >= Inside !== inside;
      const xU = aU >= Inside !== inside;
      if (!(xR || xL || xD || xU)) {
        continue;
      }
      const gx = getCrossingSlope(xR, xL, a, aR, aL);
      const gy = getCrossingSlope(xD, xU, a, aD, aU);
      const scale = (Inside - a) / Math.max(gx * gx + gy * gy, 1e-6);
      const offsetX = Math.min(1, Math.max(-1, gx * scale));
      const offsetY = Math.min(1, Math.max(-1, gy * scale));
      hasSeed[index] = 1;
      seedX[index] = quantize(Math.min(width, Math.max(0, x + 0.5 + offsetX)));
      seedY[index] = quantize(Math.min(height, Math.max(0, y + 0.5 + offsetY)));
    }
  }
  return { hasSeed, x: seedX, y: seedY };
}

function getCrossingSlope(crossesNext: boolean, crossesPrevious: boolean, a: number, next: number, previous: number) {
  if (crossesNext && (!crossesPrevious || Math.abs(next - a) >= Math.abs(a - previous))) {
    return next - a;
  }
  return crossesPrevious ? a - previous : 0.5 * (next - previous);
}

function quantize(value: number) {
  return Math.floor(value * SeedFixedPoint + 0.5) / SeedFixedPoint;
}

/**
 * For every texel in `rect`, the index of the nearest seed texel (by texel centers), or -1 without seeds.
 * Exact Euclidean distance transform with argmin (Felzenszwalb and Huttenlocher, 2012).
 */
function findNearestSeedTexelsRect(hasSeed: Uint8Array, width: number, height: number, rect: PixelRect) {
  const columns = rect.x1 - rect.x0;
  const rows = rect.y1 - rect.y0;
  const nearest = new Int32Array(width * height).fill(-1);
  if (columns <= 0 || rows <= 0) {
    return nearest;
  }

  // Pass 1: the nearest seed row in each column.
  const seedRow = new Int32Array(columns * rows);
  const last = new Int32Array(columns).fill(-1);
  for (let row = 0; row < rows; row++) {
    const sourceRow = (rect.y0 + row) * width + rect.x0;
    const targetRow = row * columns;
    for (let column = 0; column < columns; column++) {
      if (hasSeed[sourceRow + column]) {
        last[column] = row;
      }
      seedRow[targetRow + column] = last[column] ?? -1;
    }
  }
  last.fill(-1);
  for (let row = rows - 1; row >= 0; row--) {
    const sourceRow = (rect.y0 + row) * width + rect.x0;
    const targetRow = row * columns;
    for (let column = 0; column < columns; column++) {
      if (hasSeed[sourceRow + column]) {
        last[column] = row;
      }
      const index = targetRow + column;
      const above = seedRow[index] ?? -1;
      const below = last[column] ?? -1;
      if (below >= 0 && (above < 0 || below - row < row - above)) {
        seedRow[index] = below;
      }
    }
  }

  // Pass 2: the lower envelope of the parabolas (x − q)² + dy(q)² along each row.
  const cost = new Float64Array(columns);
  const vertices = new Int32Array(columns);
  const bounds = new Float64Array(columns + 1);
  for (let row = 0; row < rows; row++) {
    let count = 0;
    for (let column = 0; column < columns; column++) {
      const found = seedRow[row * columns + column] ?? -1;
      cost[column] = found < 0 ? Number.POSITIVE_INFINITY : (found - row) ** 2;
      if (found < 0) {
        continue;
      }
      while (count > 0) {
        const previous = vertices[count - 1] ?? 0;
        const crossing = getParabolaCrossing(cost, previous, column);
        if (crossing > (bounds[count - 1] ?? Number.NEGATIVE_INFINITY)) {
          bounds[count] = crossing;
          break;
        }
        count--;
      }
      if (count === 0) {
        bounds[0] = Number.NEGATIVE_INFINITY;
      }
      vertices[count] = column;
      count++;
      bounds[count] = Number.POSITIVE_INFINITY;
    }
    if (count === 0) {
      continue;
    }
    let vertex = 0;
    for (let column = 0; column < columns; column++) {
      while ((bounds[vertex + 1] ?? Number.POSITIVE_INFINITY) < column) {
        vertex++;
      }
      const seedColumn = vertices[vertex] ?? 0;
      const found = seedRow[row * columns + seedColumn] ?? 0;
      nearest[(rect.y0 + row) * width + rect.x0 + column] = (rect.y0 + found) * width + rect.x0 + seedColumn;
    }
  }
  return nearest;
}

function getParabolaCrossing(cost: Float64Array, previous: number, current: number) {
  return (
    ((cost[current] ?? 0) + current * current - ((cost[previous] ?? 0) + previous * previous)) /
    (2 * (current - previous))
  );
}
