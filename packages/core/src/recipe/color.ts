import type { BackgroundSpec } from './schema.ts';

/** The whole byte range is significant. Only the endpoints have shorter canonical forms. */
export function canonicalColor(value: string) {
  if (value === 'transparent') {
    return '#00000000';
  }
  if (!value.startsWith('#') || value.length !== 9) {
    return value;
  }
  const alpha = value.slice(7).toLowerCase();
  if (alpha === '00') {
    return '#00000000';
  }
  return alpha === 'ff' ? value.slice(0, 7) : value;
}

export function colorAlpha(value: string) {
  return value.length === 9 && value.startsWith('#') ? Number.parseInt(value.slice(7), 16) / 255 : 1;
}

export function backgroundAlpha(background: BackgroundSpec | undefined) {
  if (!background || 'hue' in background) {
    return 'opaque';
  }
  const colors = 'colors' in background ? background.colors : background.stops.map((stop) => stop.color);
  if (colors.every((color) => colorAlpha(color) === 1)) {
    return 'opaque';
  }
  return colors.every((color) => colorAlpha(color) === 0) ? 'clear' : 'partial';
}

const byte = (n: number) => Math.round(n).toString(16).padStart(2, '0');

// Match the renderer and CSS gradients by interpolating premultiplied sRGB.
export function interpolateColor(left: string, right: string, amount: number) {
  const a = colorAlpha(left) * (1 - amount);
  const b = colorAlpha(right) * amount;
  const alpha = a + b;

  const rgb = [1, 3, 5]
    .map((start) => {
      const channel = (hex: string) => Number.parseInt(hex.slice(start, start + 2), 16);
      return byte((a * channel(left) + b * channel(right)) / (alpha || 1));
    })
    .join('');
  return canonicalColor(('#' + rgb + byte(alpha * 255)).toUpperCase());
}
