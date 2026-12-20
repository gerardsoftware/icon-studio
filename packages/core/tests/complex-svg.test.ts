import { expect, it } from 'vite-plus/test';

import { encodePng } from '#packaging/png';
import { encodeBase64 } from '#recipe/encoding';
import { rasterizeComplexSvg } from '#renderer/complex-svg';

async function render(body: string) {
  const { data } = await rasterizeComplexSvg(`<svg viewBox="0 0 40 20">${body}</svg>`, 40, 20);
  return (x: number, y = 10) => Array.from(data.subarray((40 * y + x) * 4, (40 * y + x) * 4 + 4));
}

it('inherits the root fill in a luminance mask independently of the masked shape', async () => {
  const { data } = await rasterizeComplexSvg(
    `<svg viewBox="0 0 40 20" fill="white">
      <defs><mask id="m"><rect width="40" height="20"/></mask></defs>
      <rect width="40" height="20" fill="red" mask="url(#m)"/>
    </svg>`,
    40,
    20,
  );
  expect(Array.from(data.subarray(0, 4))).toEqual([255, 0, 0, 255]);
});

it('uses the nearest inherited mask paint and respects child overrides', async () => {
  const pixel = await render(`<style>.palette { color: white; fill: currentColor }</style>
    <g color="black" fill="black"><defs class="palette">
      <mask id="m" fill="inherit">
        <rect width="40" height="20"/>
        <rect x="20" width="20" height="20" fill="black"/>
      </mask>
    </defs></g>
    <rect width="40" height="20" color="black" fill="blue" mask="url(#m)"/>`);
  expect(pixel(10)).toEqual([0, 0, 255, 255]);
  expect(pixel(30)[3]).toBe(0);
});

it('inherits the clip rule from the definition ancestors', async () => {
  const pixel = await render(`<defs clip-rule="evenodd"><clipPath id="clip">
    <path d="M0 0H40V20H0Z M10 5H30V15H10Z"/>
    </clipPath></defs>
    <rect width="40" height="20" fill="red" clip-path="url(#clip)"/>`);
  expect(pixel(5)).toEqual([255, 0, 0, 255]);
  expect(pixel(20)[3]).toBe(0);
});

it('clips nested viewports and applies a luminance mask to the whole use instance', async () => {
  const pixel = await render(`
    <defs><rect id="tile" x="-10" width="40" height="20"/></defs>
    <mask id="cut"><rect width="40" height="20" fill="white"/><circle cx="20" cy="10" r="4"/></mask>
    <g mask="url(#cut)" opacity=".5">
      <svg x="10" width="20" height="20" viewBox="0 0 20 20" overflow="hidden">
        <use href="#tile"/><use href="#tile" fill="red"/>
      </svg>
    </g>`);
  expect(pixel(8)[3]).toBe(0);
  expect(pixel(12)).toEqual([255, 0, 0, 128]);
  expect(pixel(20)[3]).toBe(0);
  expect(pixel(31)[3]).toBe(0);
});

it('inherits currentColor for gradient stops and respects local overrides and opacity', async () => {
  const pixel = await render(`<style>svg { color: red } stop { stop-color: currentColor }</style>
    <defs>
      <linearGradient id="root"><stop/><stop offset="1"/></linearGradient>
      <radialGradient id="local" color="blue"><stop color="inherit" stop-opacity=".5"/><stop offset="1" stop-opacity=".5"/></radialGradient>
      <linearGradient id="override"><stop color="white"/><stop offset="1" color="white"/></linearGradient>
    </defs>
    <rect width="10" height="20" fill="url(#root)" color="blue"/>
    <rect x="10" width="10" height="20" fill="url(#local)"/>
    <rect x="20" width="10" height="20" fill="url(#override)"/>`);
  expect(pixel(5)).toEqual([255, 0, 0, 255]);
  expect(pixel(15)).toEqual([0, 0, 255, 128]);
  expect(pixel(25)).toEqual([255, 255, 255, 255]);
});

it('preserves the referencing gradient color when borrowing stops', async () => {
  const pixel = await render(`<defs color="red">
    <linearGradient id="base"><stop stop-color="currentColor"/><stop offset="1" stop-color="currentColor"/></linearGradient>
    <linearGradient id="alias" href="#base" color="blue"/>
    </defs><rect width="40" height="20" fill="url(#alias)"/>`);
  expect(pixel(10)).toEqual([0, 0, 255, 255]);
});

it('colors a monochrome export through a white alpha silhouette and an object bounding box gradient', async () => {
  const pixel = await render(`
    <filter id="white"><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0"/></filter>
    <mask id="m"><g filter="url(#white)"><rect x="10" width="20" height="20"/></g></mask>
    <linearGradient id="fade"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>
    <rect x="10" width="20" height="20" fill="url(#fade)" mask="url(#m)"/>`);
  expect(pixel(5)[3]).toBe(0);
  expect(pixel(11)[0]).toBeGreaterThan(220);
  expect(pixel(28)[2]).toBeGreaterThan(220);
});

it.each([
  ['type="saturate" values="0"', [127, 127, 127, 255]],
  ['type="saturate" values="0" color-interpolation-filters="sRGB"', [54, 54, 54, 255]],
  ['type="hueRotate" values="90" color-interpolation-filters="sRGB"', [0, 91, 0, 255]],
  ['type="luminanceToAlpha"', [0, 0, 0, 54]],
] as const)('applies SVG color matrix %s', async (attrs, expected) => {
  const pixel = await render(`<filter id="fx"><feColorMatrix ${attrs}/></filter>
    <rect width="40" height="20" fill="red" filter="url(#fx)"/>`);
  expect(pixel(10)).toEqual(expected);
});

it('inherits the filter color space and honors a primitive override', async () => {
  const pixel = await render(`<defs color-interpolation-filters="sRGB">
    <filter id="inherited"><feColorMatrix type="saturate" values="0"/></filter>
    <filter id="override"><feColorMatrix type="saturate" values="0" color-interpolation-filters="linearRGB"/></filter>
    </defs>
    <rect width="20" height="20" fill="red" filter="url(#inherited)"/>
    <rect x="20" width="20" height="20" fill="red" filter="url(#override)"/>`);
  expect(pixel(10)).toEqual([54, 54, 54, 255]);
  expect(pixel(30)).toEqual([127, 127, 127, 255]);
});

it.each(['', 'type="matrix"', 'type="saturate"', 'type="hueRotate"', 'values="1 2"'])(
  'keeps the selected input for identity color filters (%s)',
  async (attrs) => {
    const pixel = await render(`<filter id="fx">
      <feOffset dx="6" result="shift"/><feFlood flood-color="blue"/>
      <feColorMatrix in="shift" ${attrs}/></filter>
      <rect width="20" height="20" fill="red" filter="url(#fx)"/>`);
    expect(pixel(2)[3]).toBe(0);
    expect(pixel(10)).toEqual([255, 0, 0, 255]);
  },
);

it('keeps embedded SVG references local and decodes PNGs without a browser', async () => {
  const svg = encodeBase64(
    new TextEncoder().encode(
      '<svg width="10" height="10"><defs><rect id="tile" width="5" height="10"/></defs><use href="#tile" fill="blue"/></svg>',
    ),
  );
  const png = encodeBase64(encodePng(new Uint8Array([255, 0, 0, 255]), 1, 1));
  const pixel = await render(`<defs><circle id="tile" r="1"/></defs>
    <image width="20" height="20" href="data:image/svg+xml;base64,${svg}"/>
    <image x="20" width="20" height="20" xlink:href="data:image/png;base64,${png}"/>`);
  expect(pixel(4)).toEqual([0, 0, 255, 255]);
  expect(pixel(16)[3]).toBe(0);
  expect(pixel(30)).toEqual([255, 0, 0, 255]);
});

it('keeps local filter image references in user coordinates', async () => {
  const pixel = await render(`<defs><g id="backdrop"><rect x="10" width="10" height="20" fill="red"/></g></defs>
    <filter id="fx" filterUnits="userSpaceOnUse">
      <feImage href="#backdrop" x="5" y="0" width="25" height="20"/>
    </filter><rect width="40" height="20" filter="url(#fx)"/>`);
  expect(pixel(9)[3]).toBe(0);
  expect(pixel(10)).toEqual([255, 0, 0, 255]);
  expect(pixel(20)[3]).toBe(0);
});

it('fits a PNG filter image inside its subregion before using the named result', async () => {
  const png = encodeBase64(encodePng(new Uint8Array([255, 0, 0, 255]), 1, 1));
  const pixel = await render(`<filter id="fx" filterUnits="userSpaceOnUse" x="0" y="0" width="40" height="20">
    <feImage href="data:image/png;base64,${png}" x="4" width="30" height="20" result="tile"/>
    <feOffset in="tile" dx="2"/>
    </filter><rect width="40" height="20" filter="url(#fx)"/>`);
  expect(pixel(8)[3]).toBe(0);
  expect(pixel(12)).toEqual([255, 0, 0, 255]);
  expect(pixel(29)).toEqual([255, 0, 0, 255]);
  expect(pixel(32)[3]).toBe(0);
});

it('draws embedded SVG filter images in object-relative coordinates', async () => {
  const svg = encodeURIComponent('<svg viewBox="0 0 1 1"><rect width="1" height="1" fill="blue"/></svg>');
  const pixel = await render(`<filter id="fx" primitiveUnits="objectBoundingBox">
    <feImage xlink:href="data:image/svg+xml,${svg}" x=".25" y="0" width=".5" height="1" preserveAspectRatio="none"/>
    </filter><rect x="10" width="20" height="20" filter="url(#fx)"/>`);
  expect(pixel(14)[3]).toBe(0);
  expect(pixel(20, 2)).toEqual([0, 0, 255, 255]);
  expect(pixel(25)[3]).toBe(0);
});

it('rejects scripts in an embedded SVG filter image', async () => {
  const svg = encodeURIComponent('<svg viewBox="0 0 1 1"><script/></svg>');
  await expect(
    render(`<filter id="fx"><feImage href="data:image/svg+xml,${svg}"/></filter>
    <rect width="40" height="20" filter="url(#fx)"/>`),
  ).rejects.toThrow(/script/i);
});

it('ignores editor subtrees before collecting styles, references and filter primitives', async () => {
  const pixel = await render(`<g xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd">
    <style>.mark { fill: red }</style>
    <sodipodi:namedview pagecolor="#fff">
      <style>.mark { fill: blue }</style>
      <rect width="40" height="20"/>
    </sodipodi:namedview>
    <filter id="fx"><sodipodi:guide/><feOffset dx="5"/></filter>
    <use href="#tile" filter="url(#fx)"/>
    <defs><rect id="tile" class="mark" width="20" height="20"/></defs>
    <metadata><style>.mark { fill: green }</style></metadata>
  </g>`);
  expect(pixel(2)[3]).toBe(0);
  expect(pixel(10)).toEqual([255, 0, 0, 255]);
  expect(pixel(30)[3]).toBe(0);
});

it('resolves the same prefix against the nearest namespace declaration', async () => {
  const pixel = await render(`<g xmlns:art="urn:editor">
    <art:rect width="40" height="20" fill="blue"/>
    <g xmlns:art="http://www.w3.org/2000/svg">
      <art:style>rect { fill: red }</art:style>
      <art:rect width="20" height="20"/>
    </g>
  </g>`);
  expect(pixel(10)).toEqual([255, 0, 0, 255]);
  expect(pixel(30)[3]).toBe(0);
});

it.each(['1in', '72pt', '6pc', '2.54cm', '25.4mm', '101.6Q', '9.6e1px'])(
  'resolves %s as 96 user units before viewBox scaling',
  async (width) => {
    const { data } = await rasterizeComplexSvg(
      `<svg viewBox="0 0 192 192">
      <style>rect { fill: red }</style>
      <rect x="12pt" width="${width}" height="72pt"/>
    </svg>`,
      48,
      48,
    );
    const alpha = (x: number, y: number) => data[(48 * y + x) * 4 + 3];
    expect([alpha(3, 0), alpha(4, 0), alpha(27, 23), alpha(28, 23), alpha(27, 24)]).toEqual([0, 255, 255, 0, 0]);
  },
);

it('resolves importance per property before specificity, source order and inline styles', async () => {
  const pixel = await render(`<style>
    #first { fill: blue }
    .mark { fill: green !important; fill-opacity: .25 }
    .mark { fill: red !important; fill: blue }
    #second { fill: blue !important }
  </style>
  <rect id="first" class="mark" width="10" height="20" style="fill: blue; fill-opacity: 1"/>
  <rect id="second" class="mark" x="10" width="10" height="20" style="fill-opacity: 1"/>
  <rect class="mark" x="20" width="10" height="20" style="fill: white ! IMPORTANT; fill: blue; fill-opacity: 1"/>
  <rect class="mark" x="30" width="10" height="20" style="fill: blue"/>`);
  expect(pixel(5)).toEqual([255, 0, 0, 255]);
  expect(pixel(15)).toEqual([0, 0, 255, 255]);
  expect(pixel(25)).toEqual([255, 255, 255, 255]);
  expect(pixel(35)).toEqual([255, 0, 0, 64]);
});

function drawDashes(array: string, shift: string) {
  // The inner viewport has a normalized diagonal of 100 user units.
  return rasterizeComplexSvg(
    `<svg viewBox="0 0 300 60">
    <svg x="10" y="10" width="280" height="40" viewBox="0 0 140 20">
      <path d="M0 10H140" stroke="red" stroke-width="2" stroke-dasharray="${array}" stroke-dashoffset="${shift}"/>
    </svg></svg>`,
    300,
    60,
  );
}

it.each([
  ['10% 10%', '0', '10 10', '0'],
  ['10 10', '5%', '10 10', '5'],
  ['10%, 5, 5%', '-5%', '10, 5, 5', '-5'],
])('resolves dash lengths %s and offset %s in the nested viewport', async (dash, offset, lengths, phase) => {
  const actual = await drawDashes(dash, offset);
  const expected = await drawDashes(lengths, phase);
  expect(expected.data.some((v) => v > 0)).toBe(true);
  expect(actual.data.findIndex((value, i) => value !== expected.data[i])).toBe(-1);
});

it.each([
  ['scale(2)', 'M0 5H20', 'M0 10H40', '4 4', '0'],
  ['scale(2)', 'M0 5H20', 'M0 10H40', '4 2 3', '-2'],
  ['scale(2 4)', 'M2 0V4H18', 'M4 0V16H36', '4 4', '2'],
])('keeps non-scaling dash lengths and phase fixed under %s on %s', async (transform, local, world, dash, offset) => {
  const stroke = `stroke="blue" fill="none" stroke-width="2" stroke-dasharray="${dash}" stroke-dashoffset="${offset}"`;
  const draw = (path: string) =>
    rasterizeComplexSvg(`<svg viewBox="0 0 40 20"><path ${path} ${stroke}/></svg>`, 40, 20);
  const actual = await draw(`d="${local}" transform="${transform}" vector-effect="non-scaling-stroke"`);
  const expected = await draw(`d="${world}"`);
  expect(expected.data.some((v) => v > 0)).toBe(true);
  expect(actual.data).toEqual(expected.data);
});

it('keeps gradients and patterns aligned when stroking a transformed path in device space', async () => {
  const pixel = await render(`<linearGradient id="g" gradientUnits="userSpaceOnUse" x2="20">
    <stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>
    <pattern id="p" patternUnits="userSpaceOnUse" width="10" height="10">
      <rect width="5" height="10" fill="red"/></pattern>
    <g transform="scale(2)" stroke-width="4">
      <path d="M0 2H20" stroke="url(#g)" vector-effect="non-scaling-stroke"/>
      <path d="M0 7H20" stroke="url(#p)" vector-effect="non-scaling-stroke"/>
    </g>`);
  expect(pixel(19, 4)[0]).toBeGreaterThan(120);
  expect(pixel(19, 4)[2]).toBeGreaterThan(120);
  expect(pixel(7, 14)).toEqual([255, 0, 0, 255]);
  expect(pixel(12, 14)[3]).toBe(0);
});

it('applies dashed stylesheet strokes under transformed clip paths', async () => {
  const pixel = await render(`<style>.line { stroke: blue; stroke-width: 4; stroke-dasharray: 5 5 }</style>
    <clipPath id="crop" transform="translate(10 0)"><rect width="30" height="20"/></clipPath>
    <path class="line" d="M0 10 H40" clip-path="url(#crop)"/>`);
  expect(pixel(2)[3]).toBe(0);
  expect(pixel(12)).toEqual([0, 0, 255, 255]);
  expect(pixel(17)[3]).toBe(0);
});

it('uses the flood primitive color before the filter color and keeps flood opacity', async () => {
  const pixel = await render(`<filter id="fx" color="blue">
    <feFlood color="red" flood-color="currentColor" flood-opacity=".5"/>
    </filter><rect width="40" height="20" filter="url(#fx)"/>`);
  expect(pixel(10)).toEqual([255, 0, 0, 128]);
});

it('inherits shadow color from the filter definition even when the target has a different color', async () => {
  const pixel = await render(`<style>.palette { color: blue }</style>
    <defs class="palette"><filter id="fx" filterUnits="userSpaceOnUse">
    <feDropShadow dx="12" dy="0" stdDeviation="0" style="color:inherit; flood-color:currentColor"/>
    </filter></defs>
    <rect color="red" width="10" height="20" filter="url(#fx)"/>`);
  expect(pixel(15)).toEqual([0, 0, 255, 255]);
});

it.each([
  ['', '', 188],
  ['color-interpolation-filters="sRGB"', '', 128],
  ['color-interpolation-filters="sRGB"', 'color-interpolation-filters="linearRGB"', 188],
] as const)('averages arithmetic inputs in the filter color space (%s %s)', async (filter, composite, expected) => {
  const pixel = await render(`<filter id="fx" ${filter}>
    <feFlood flood-color="blue" result="back"/>
    <feComposite operator="arithmetic" in="SourceGraphic" in2="back" k2=".5" k3=".5" ${composite}/>
    </filter><rect width="40" height="20" fill="red" filter="url(#fx)"/>`);
  expect(pixel(20)).toEqual([expected, 0, expected, 255]);
});

it('keeps arithmetic inputs premultiplied in linear RGB and handles zero alpha', async () => {
  const pixel = await render(`<filter id="fx">
    <feFlood flood-color="blue" flood-opacity=".5" result="back"/>
    <feComposite operator="arithmetic" in="SourceGraphic" in2="back" k2=".5" k3=".5"/>
    </filter><g filter="url(#fx)">
    <rect width="20" height="20" fill="red" fill-opacity=".5"/>
    <rect x="20" width="20" height="20" fill="none"/>
    </g>`);
  expect(pixel(10)).toEqual([187, 0, 187, 128]);
  expect(pixel(30)).toEqual([0, 0, 255, 64]);
});

it.each([
  ['', '', 167],
  ['color-interpolation-filters="sRGB"', '', 192],
  ['color-interpolation-filters="sRGB"', 'color-interpolation-filters="linearRGB"', 167],
] as const)('screens gray in the filter color space (%s %s)', async (filter, blend, expected) => {
  const pixel = await render(`<filter id="fx" ${filter}>
    <feFlood flood-color="#808080" result="gray"/>
    <feBlend mode="screen" in="SourceGraphic" in2="gray" ${blend}/>
    </filter><rect width="40" height="20" fill="#808080" filter="url(#fx)"/>`);
  const [r, g, b, a] = pixel(20);
  expect([g, b, a]).toEqual([r, r, 255]);
  expect(Math.abs((r ?? 0) - expected)).toBeLessThanOrEqual(1);
});

// Reference values from the W3C blend equations in linear RGB, rounded after conversion to sRGB.
it.each([
  ['normal', [48, 192, 224]],
  ['multiply', [37, 70, 140]],
  ['screen', [210, 201, 236]],
  ['overlay', [145, 98, 192]],
  ['darken', [48, 96, 160]],
  ['lighten', [208, 192, 224]],
  ['color-dodge', [211, 136, 255]],
  ['color-burn', [0, 0, 101]],
  ['hard-light', [54, 113, 214]],
  ['soft-light', [172, 100, 182]],
  ['difference', [204, 172, 168]],
  ['exclusion', [207, 191, 199]],
  ['plus-lighter', [212, 210, 255]],
  ['hue', [48, 167, 195]],
  ['saturation', [226, 61, 164]],
  ['color', [0, 169, 199]],
  ['luminosity', [223, 130, 180]],
] as const)('blends distinct linear colors with %s', async (mode, expected) => {
  const pixel = await render(`<filter id="fx">
    <feFlood flood-color="#d060a0" result="back"/>
    <feBlend mode="${mode}" in="SourceGraphic" in2="back"/>
    </filter><rect width="40" height="20" fill="#30c0e0" filter="url(#fx)"/>`);
  const actual = pixel(10);
  expect(actual[3]).toBe(255);
  for (const [index, channel] of expected.entries()) {
    expect(actual[index]).toBeGreaterThanOrEqual(channel - 1);
    expect(actual[index]).toBeLessThanOrEqual(channel + 1);
  }
});

it('preserves dark colors through linear RGB blend intermediates', async () => {
  const pixel = await render(`<filter id="fx">
    <feBlend in="SourceGraphic" in2="SourceGraphic" mode="normal"/>
    </filter><rect width="40" height="20" fill="#041144" filter="url(#fx)"/>`);
  expect(pixel(10)).toEqual([4, 17, 68, 255]);
});

it('blends a translucent foreground over a separate background in linear RGB', async () => {
  const pixel = await render(`<filter id="fx">
    <feFlood flood-color="blue" result="back"/>
    <feBlend in="SourceGraphic" in2="back"/>
    </filter><rect width="40" height="20" fill="red" fill-opacity=".5" filter="url(#fx)"/>`);
  expect(pixel(10)).toEqual([188, 0, 187, 255]);
});

it.each([
  ['normal', [255, 0, 0, 255]],
  ['screen', [255, 0, 255, 255]],
] as const)('blends the source over a named shadow with %s', async (mode, overlap) => {
  const pixel = await render(`<filter id="fx" filterUnits="userSpaceOnUse">
    <feOffset in="SourceAlpha" dx="6" result="shift"/>
    <feFlood flood-color="blue"/><feComposite in2="shift" operator="in" result="shadow"/>
    <feBlend mode="${mode}" in="SourceGraphic" in2="shadow"/></filter>
    <rect x="4" y="5" width="10" height="10" fill="red" filter="url(#fx)"/>`);
  expect(pixel(6)).toEqual([255, 0, 0, 255]);
  expect(pixel(12)).toEqual(overlap);
  expect(pixel(18)).toEqual([0, 0, 255, 255]);
});

it('transfers alpha independently and keeps the original unpremultiplied color', async () => {
  const pixel = await render(`<filter id="fx"><feComponentTransfer>
    <feFuncA type="linear" slope=".5"/>
    </feComponentTransfer></filter>
    <g filter="url(#fx)">
      <rect width="20" height="20" fill="red"/>
      <rect x="20" width="20" height="20" fill="red" fill-opacity=".5"/>
    </g>`);
  expect(pixel(10)).toEqual([255, 0, 0, 128]);
  expect(pixel(30)).toEqual([255, 0, 0, 64]);
});

it('applies table, discrete and gamma transfers per channel with the last function winning', async () => {
  const pixel = await render(`<filter id="fx" color-interpolation-filters="sRGB">
    <feComponentTransfer>
      <feFuncR type="linear" slope="0"/>
      <feFuncR type="table" tableValues="1 0.5 0"/>
      <feFuncG type="discrete" tableValues="0, .25, 1"/>
      <feFuncB type="gamma" amplitude=".5" exponent="2" offset=".1"/>
      <feFuncA type="identity"/>
    </feComponentTransfer></filter>
    <g filter="url(#fx)"><rect width="20" height="20" fill="#408080"/>
    <rect x="20" width="20" height="20" fill="white"/></g>`);
  expect(pixel(10)).toEqual([191, 64, 58, 255]);
  expect(pixel(30)).toEqual([0, 255, 153, 255]);
});

it('transfers named results in linear RGB by default and keeps empty tables unchanged', async () => {
  const pixel = await render(`<filter id="fx">
    <feOffset dx="4" result="shift"/><feFlood flood-color="green"/>
    <feComponentTransfer in="shift" width="20">
      <feFuncR type="linear" slope="0" intercept=".5"/>
      <feFuncB type="table" tableValues=""/>
    </feComponentTransfer></filter>
    <rect width="40" height="20" fill="blue" filter="url(#fx)"/>`);
  expect(pixel(2)[3]).toBe(0);
  expect(pixel(10)).toEqual([188, 0, 255, 255]);
  expect(pixel(25)[3]).toBe(0);
});

it.each([
  ['operator="dilate" radius="2"', 8, 3],
  ['radius="2, 1"', 12, 6],
  ['operator="erode" radius="1 2"', 11, 7],
  ['operator="dilate"', 10, 5],
  ['radius="0 2"', 10, 5],
  ['radius="-1"', 10, 5],
] as const)('applies SVG morphology to each axis (%s)', async (attrs, left, top) => {
  const pixel = await render(`<filter id="fx" filterUnits="userSpaceOnUse">
    <feMorphology ${attrs}/>
    </filter><rect x="10" y="5" width="20" height="10" fill="red" filter="url(#fx)"/>`);
  expect(pixel(left, top)).toEqual([255, 0, 0, 255]);
  expect(pixel(left - 1)[3]).toBe(0);
  expect(pixel(20, top - 1)[3]).toBe(0);
  expect(pixel(39 - left, 19 - top)).toEqual([255, 0, 0, 255]);
  expect(pixel(40 - left)[3]).toBe(0);
  expect(pixel(20, 20 - top)[3]).toBe(0);
});

it('dilates a named alpha silhouette in object-relative units and clips the result', async () => {
  const pixel = await render(`<filter id="fx" primitiveUnits="objectBoundingBox" filterUnits="userSpaceOnUse">
    <feMorphology in="SourceAlpha" operator="dilate" radius=".1" x="0" width="1.1" result="expanded"/>
    <feFlood flood-color="blue"/><feComposite in2="expanded" operator="in"/>
    </filter><rect x="10" y="5" width="20" height="10" filter="url(#fx)"/>`);
  expect(pixel(9)[3]).toBe(0);
  expect(pixel(31, 4)).toEqual([0, 0, 255, 255]);
  expect(pixel(32)[3]).toBe(0);
  expect(pixel(20, 3)[3]).toBe(0);
});

it('uses the filter origin when a flood specifies only width and height', async () => {
  const pixel = await render(`<filter id="fx" filterUnits="userSpaceOnUse" x="5" y="2" width="30" height="18">
    <feFlood width="10" height="10" flood-color="blue"/>
    </filter><rect width="40" height="20" filter="url(#fx)"/>`);
  expect(pixel(5, 2)).toEqual([0, 0, 255, 255]);
  expect(pixel(14, 11)).toEqual([0, 0, 255, 255]);
  expect(pixel(15, 11)[3]).toBe(0);
  expect(pixel(14, 12)[3]).toBe(0);
});

it('merges disjoint named regions and ignores zero-width results', async () => {
  const pixel = await render(`<filter id="fx">
    <feFlood x="0" width="10" flood-color="red" result="a"/>
    <feFlood x="20" width="10" flood-color="blue" result="b"/>
    <feFlood width="0" result="empty"/>
    <feMerge><feMergeNode in="a"/><feMergeNode in="b"/><feMergeNode in="empty"/></feMerge>
    </filter><rect width="40" height="20" filter="url(#fx)"/>`);
  expect(pixel(5)).toEqual([255, 0, 0, 255]);
  expect(pixel(15)[3]).toBe(0);
  expect(pixel(25)).toEqual([0, 0, 255, 255]);
  expect(pixel(35)[3]).toBe(0);
});

it('clips a flood to its own subregion before later filters sample it by name', async () => {
  const pixel = await render(`<filter id="fx" filterUnits="userSpaceOnUse" x="0" y="0" width="40" height="20">
    <feFlood x="10%" y="5" width="10" height="50%" flood-color="red" result="patch"/>
    <feFlood flood-color="blue"/>
    <feOffset in="patch" dx="8" x="0" y="0" width="40" height="20"/>
    </filter><rect width="40" height="20" filter="url(#fx)"/>`);
  expect(pixel(11)[3]).toBe(0);
  expect(pixel(12, 5)).toEqual([255, 0, 0, 255]);
  expect(pixel(21, 14)).toEqual([255, 0, 0, 255]);
  expect(pixel(22)[3]).toBe(0);
  expect(pixel(16, 15)[3]).toBe(0);
});

it('clips object-relative primitives to a translated group and inherits the input subregion', async () => {
  const pixel = await render(`<filter id="fx" primitiveUnits="objectBoundingBox">
    <feFlood x=".25" y="0" width="50%" height="1" flood-color="red"/>
    <feOffset dx=".25"/>
    </filter><g filter="url(#fx)"><rect x="10" y="5" width="20" height="10"/></g>`);
  expect(pixel(19)[3]).toBe(0);
  expect(pixel(20)).toEqual([255, 0, 0, 255]);
  expect(pixel(24)).toEqual([255, 0, 0, 255]);
  expect(pixel(25)[3]).toBe(0);
});

it('skips descriptions in filters and merge nodes without changing the prior result', async () => {
  const pixel = await render(`<filter id="fx" filterUnits="userSpaceOnUse">
    <title>Shadow</title><feOffset dx="12"/>
    <desc>Use the offset image</desc><feOffset dx="2" result="shift"/>
    <feMerge><title>Both layers</title><feMergeNode in="shift"/><desc>Original</desc>
      <feMergeNode in="SourceGraphic"/></feMerge><desc>End</desc>
    </filter><rect width="10" height="20" fill="red" filter="url(#fx)"/>`);
  expect(pixel(5)).toEqual([255, 0, 0, 255]);
  expect(pixel(13)[3]).toBe(0);
  expect(pixel(14)).toEqual([255, 0, 0, 255]);
});

it.each([
  ['', '', 'R', 'G', 6],
  ['color-interpolation-filters="sRGB"', '', 'R', 'G', 0],
  ['color-interpolation-filters="sRGB"', 'color-interpolation-filters="linearRGB"', 'B', 'G', 6],
] as const)('uses the selected displacement map color space (%s %s)', async (filter, map, x, y, shift) => {
  const pixel = await render(`<filter id="fx" filterUnits="userSpaceOnUse" ${filter}>
    <feFlood flood-color="#808080" result="map"/>
    <feDisplacementMap in="SourceGraphic" in2="map" scale="20" xChannelSelector="${x}" yChannelSelector="${y}" ${map}/>
    </filter><rect x="5" y="3" width="8" height="6" fill="#4080c0" filter="url(#fx)"/>`);
  expect(pixel(6 + shift, 4 + shift)).toEqual([64, 128, 192, 255]);
  expect(pixel(3 + shift, 4 + shift)[3]).toBe(0);
  expect(pixel(6 + shift, 1 + shift)[3]).toBe(0);
});

it('leaves displacement alpha unchanged when the other axis uses linear RGB', async () => {
  const pixel = await render(`<filter id="fx" filterUnits="userSpaceOnUse">
    <feFlood flood-color="#808080" flood-opacity=".5" result="map"/>
    <feDisplacementMap in="SourceGraphic" in2="map" scale="20" yChannelSelector="G"/>
    </filter><rect x="5" y="3" width="4" height="4" fill="red" filter="url(#fx)"/>`);
  expect(pixel(7, 11)).toEqual([255, 0, 0, 255]);
  expect(pixel(7, 5)[3]).toBe(0);
});

function blurBoundary(filter = '', primitive = '') {
  return render(`<filter id="fx" ${filter}>
    <feGaussianBlur stdDeviation="2" ${primitive}/></filter>
    <g filter="url(#fx)">
      <rect width="20" height="20" fill="black"/>
      <rect x="20" width="20" height="20" fill="white"/>
    </g>`);
}

it('blurs a black and white boundary in the inherited or overridden filter color space', async () => {
  const srgb = 'color-interpolation-filters="sRGB"';
  const direct = await blurBoundary(srgb);
  const linear = await blurBoundary();
  const override = await blurBoundary(srgb, 'color-interpolation-filters="linearRGB"');
  for (const x of [19, 20]) {
    const value = (direct(x)[0] ?? 0) / 255;
    expect(value).toBeGreaterThan(0.3);
    expect(value).toBeLessThan(0.7);
    const expected = 255 * (1.055 * value ** (1 / 2.4) - 0.055);
    expect(Math.abs((linear(x)[0] ?? 0) - expected)).toBeLessThan(2);
    expect(override(x)).toEqual(linear(x));
    expect(linear(x)[3]).toBe(255);
  }
});

it('keeps dark colors intact when the blur radius is zero', async () => {
  const pixel = await render(`<filter id="fx"><feGaussianBlur stdDeviation="0"/></filter>
    <rect width="40" height="20" fill="#041144" filter="url(#fx)"/>`);
  expect(pixel(15)).toEqual([4, 17, 68, 255]);
});

it.each(['fractalNoise', 'turbulence'])('renders repeatable seeded %s independent of prior inputs', async (type) => {
  async function noiseRow(seed: number, freq: string, octaves: number) {
    const pixel = await render(`<filter id="fx">
    <feFlood width="2" flood-color="red"/>
    <feTurbulence type="${type}" baseFrequency="${freq}" seed="${seed}" numOctaves="${octaves}" result="noise"/>
    <feOffset in="noise" dx="2"/>
    </filter><rect width="40" height="20" filter="url(#fx)"/>`);
    return Array.from({ length: 30 }, (_, x) => pixel(x + 5));
  }
  const pixels = await noiseRow(3, '.05', 2);
  expect(new Set(pixels.map((p) => p[3])).size).toBeGreaterThan(5);
  expect(await noiseRow(3.5, '.05 .05', 2)).toEqual(pixels);
  expect(await noiseRow(4, '.05', 2)).not.toEqual(pixels);
  expect(await noiseRow(3, '.05 .09', 2)).not.toEqual(pixels);
  expect(await noiseRow(3, '.05', 1)).not.toEqual(pixels);
});

function noise(attrs: string) {
  return render(`<filter id="fx"><feTurbulence ${attrs}/></filter>
    <rect width="40" height="20" filter="url(#fx)"/>`);
}

it('stitches turbulence to the primitive subregion and clips the tile', async () => {
  const tile = 'type="fractalNoise" x="0" y="0" width="20" height="20" stitchTiles="stitch"';
  const adjusted = await noise(`${tile} baseFrequency=".054"`);
  const exact = await noise(`${tile} baseFrequency=".05"`);
  expect(adjusted(5)).toEqual(exact(5));
  expect(adjusted(19)).toEqual(exact(19));
  expect(adjusted(19)[3]).toBeGreaterThan(0);
  expect(adjusted(20)[3]).toBe(0);
});

it('respects turbulence defaults and the filter color space', async () => {
  expect((await noise(''))(10)).toEqual([0, 0, 0, 0]);
  const gray = 'type="fractalNoise"';
  const linear = (await noise(gray))(10);
  const srgb = (await noise(`${gray} color-interpolation-filters="sRGB"`))(10);
  expect(linear[3]).toBe(128);
  expect(srgb[3]).toBe(128);
  expect(linear[0]).toBeGreaterThan(184);
  expect(srgb[0]).toBe(128);
});

it('merges named shadow filter inputs behind the source', async () => {
  const pixel = await render(`<filter id="shadow" filterUnits="userSpaceOnUse">
    <feGaussianBlur in="SourceAlpha" stdDeviation="1"/><feOffset dx="12" result="shift"/>
    <feFlood flood-color="blue"/><feComposite in2="shift" operator="in" result="shadow"/>
    <feMerge><feMergeNode in="shadow"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <rect x="4" y="5" width="10" height="10" fill="red" filter="url(#shadow)"/>`);
  expect(pixel(8)).toEqual([255, 0, 0, 255]);
  expect(pixel(20)).toEqual([0, 0, 255, 255]);
  expect(pixel(26)[3]).toBeGreaterThan(0);
  expect(pixel(30)[3]).toBe(0);
});

it.each([
  ['<metadata><script>bad()</script></metadata>', /script/i],
  ['<metadata><rect id="hidden" width="20" height="10"/></metadata><use href="#hidden"/>', /Unsupported SVG reference/],
  ['<s:unknown xmlns:s="http://www.w3.org/2000/svg"/>', /Unsupported SVG element/],
  ['<use id="loop" href="#loop"/>', /Circular SVG/],
  ['<mask id="loop" mask="url(#loop)"/><rect width="10" height="10" mask="url(#loop)"/>', /Circular SVG/],
  ['<unknown/>', /Unsupported SVG element/],
  [
    '<image width="20" height="20" href="data:image/svg+xml,%3Csvg%20viewBox=%220%200%201%201%22%3E%3Cscript/%3E%3C/svg%3E"/>',
    /script/i,
  ],
])('rejects unsafe or unsupported drawing %s', async (body, message) => {
  await expect(render(body)).rejects.toThrow(message);
});

it('resolves object-relative alpha masks against transformed group contents', async () => {
  const pixel = await render(`<mask id="half" maskContentUnits="objectBoundingBox" mask-type="alpha">
    <rect width=".5" height="1" fill="black"/></mask>
    <g mask="url(#half)"><rect transform="translate(20 0)" width="16" height="20"/></g>`);
  expect(pixel(24)[3]).toBe(255);
  expect(pixel(32)[3]).toBe(0);
});

it('clips filtered groups and use instances relative to their artwork without clearing the backdrop', async () => {
  const pixel = await render(`<filter id="half" x="0" width="50%"><feOffset dx="0"/></filter>
    <defs><rect id="tile" width="16" height="10" fill="red"/></defs>
    <rect width="40" height="20" fill="blue"/>
    <g filter="url(#half)" fill="red">
      <rect transform="translate(20 0)" width="8" height="10"/>
      <rect x="28" width="8" height="10"/>
    </g>
    <use href="#tile" x="20" y="10" filter="url(#half)"/>`);
  for (const y of [5, 15]) {
    expect(pixel(27, y)).toEqual([255, 0, 0, 255]);
    expect(pixel(28, y)).toEqual([0, 0, 255, 255]);
  }
});

it('scales filter primitives by the artwork bounds independently of the filter region', async () => {
  const artwork = '<g filter="url(#fx)"><use href="#tile" x="10" y="10"/></g>';
  const svg = (units: string, offset: string, blur: string) => `<svg viewBox="0 0 160 100">
    <filter id="fx" filterUnits="userSpaceOnUse" x="0" y="0" width="160" height="100" primitiveUnits="${units}">
      <feOffset ${offset}/><feGaussianBlur stdDeviation="${blur}"/>
      <feDropShadow ${offset} stdDeviation="${blur}" flood-color="blue"/>
    </filter>
    <defs><rect id="tile" width="100" height="50" fill="red"/></defs>
    ${artwork}
  </svg>`;
  const relative = await rasterizeComplexSvg(svg('objectBoundingBox', 'dx=".1" dy=".2"', '.04'), 160, 100);
  const absolute = await rasterizeComplexSvg(svg('userSpaceOnUse', 'dx="10" dy="10"', '4 2'), 160, 100);
  expect(relative.data[(40 * 160 + 40) * 4 + 3]).toBe(255);
  expect(relative.data.findIndex((value, index) => value !== absolute.data[index])).toBe(-1);
});
