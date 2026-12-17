import { describe, expect, it } from 'vite-plus/test';

import { displayColor, readColor } from '#studio/color-input';

describe('Color input', () => {
  it.each([
    [' 05a48d ', '#05A48D'],
    ['#fa0', '#FFAA00'],
    ['abc', '#AABBCC'],
    ['#fa08', '#FFAA0088'],
    ['fa08', '#FFAA0088'],
    ['05a48d66', '#05A48D66'],
    ['rgb(5, 164, 141)', '#05A48D'],
    ['5 164 141', '#05A48D'],
    ['5, 164, 141, 50%', '#05A48D80'],
    ['5 164 141 .5', '#05A48D80'],
    ['5 164 141 50%', '#05A48D80'],
    ['rgb(5 164 141 / 20%)', '#05A48D33'],
    ['rgba(5, 164, 141, .5)', '#05A48D80'],
    ['120, 100%, 50%', '#00FF00'],
    ['hsl(180 100% 50%)', '#00FFFF'],
    ['hsla(180, 100%, 50%, .25)', '#00FFFF40'],
    ['180 100% 50% / .25', '#00FFFF40'],
    ['red', '#FF0000'],
    ['transparent', '#00000000'],
    ['#fff0', '#00000000'],
    ['00000000', '#00000000'],
    ['rgba(0,0,0,0)', '#00000000'],
    ['#abcdef80', '#ABCDEF80'],
    ['#ABCDEFff', '#ABCDEF'],
    ['rgba(5,164,141,0.999)', '#05A48D'],
    ['rgba(5,164,141,0.001)', '#00000000'],
    ['rgb(nope)', undefined],
    ['12345', undefined],
  ])('recognizes %s without a format hint', (input, expected) => {
    expect(readColor(input)).toBe(expected);
  });

  it.each(['#05A48D', '#05A48D80', '#66FF0101', '#00000000', '#0500FFFE'])(
    'preserves the alpha byte when copying %s between display formats',
    (hex) => {
      for (const format of ['hex', 'srgb', 'hsl'] as const) {
        expect(readColor(displayColor(hex, format))).toBe(hex);
      }
    },
  );
});
