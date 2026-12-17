import { canonicalColor } from '@icon-studio/core/browser';
import { formatColor, parseColor } from '@ui-sdk/core/color';

export type ColorFormat = 'hex' | 'srgb' | 'hsl';

export const Transparent = '#00000000';

/** Round alpha to a byte before collapsing fully clear and fully opaque colors. */
export function canonicalHex(hex: string) {
  return canonicalColor(hex.toUpperCase());
}

/** Accept a CSS color or the bare hex/channel values shown in the picker. */
export function readColor(input: string) {
  const text = input.trim();
  if (!text) {
    return;
  }
  const hex = /^(?:[a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.test(text);
  let css = text;
  if (hex) {
    css = '#' + text;
  } else if (/^[+\d.-]/.test(text)) {
    const channels = text.split(/[\s,]+/);
    const [first, second] = channels;
    const space = !first?.endsWith('%') && second?.endsWith('%') ? 'hsl' : 'rgb';
    if (channels.length === 4 && !text.includes('/')) {
      channels.splice(3, 0, '/');
      css = `${space}(${channels.join(' ')})`;
    } else {
      css = `${space}(${text})`;
    }
  }
  const color = parseColor(css);
  return color ? canonicalHex(formatColor(color, 'hex')) : undefined;
}

export function displayColor(hex: string, format: ColorFormat) {
  const color = parseColor(hex);
  if (!color || format === 'hex') {
    return hex;
  }
  // The selector already labels the channels. Keep room for the optional alpha value.
  return formatColor(color, format)
    .replaceAll(/^(?:rgb|hsl)\(|\)$/g, '')
    .replace(' / 0.', '/.');
}
