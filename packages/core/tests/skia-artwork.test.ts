import { expect, it } from 'vite-plus/test';

import { encodePng } from '#packaging/png';
import { encodeBase64 } from '#recipe/encoding';
import { shapeSvg } from '#recipe/shapes';
import { prepareVector } from '#renderer/open-pencil';
import type { PixelBuffer } from '#renderer/pixel-buffer';
import { rasterizeArtwork } from '#renderer/skia-artwork';

function pixel({ width, data }: PixelBuffer, x: number, y: number) {
  const index = (y * width + x) * 4;
  return [...data.subarray(index, index + 4)];
}

function svgUrl(svg: string) {
  return `data:image/svg+xml;base64,${encodeBase64(new TextEncoder().encode(svg))}`;
}

it('draws an offset viewBox with a transparent hole, a clip and straight gradient colors', async () => {
  const pixels = await rasterizeArtwork(
    `<svg viewBox="10 10 20 20">
    <defs>
      <linearGradient id="g"><stop stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient>
      <clipPath id="c"><rect x="10" y="10" width="20" height="15"/></clipPath>
    </defs>
    <path clip-path="url(#c)" opacity=".5" fill="url(#g)" fill-rule="evenodd"
      d="M10 10H30V30H10Z M15 15H25V25H15Z"/>
  </svg>`,
    80,
    80,
  );
  expect(pixel(pixels, 40, 40)).toEqual([0, 0, 0, 0]);
  expect(pixel(pixels, 4, 70)).toEqual([0, 0, 0, 0]);
  expect(pixel(pixels, 4, 40)[0]).toBeGreaterThan(230);
  expect(pixel(pixels, 75, 40)[2]).toBeGreaterThan(230);
  expect(pixel(pixels, 75, 40)[3]).toBe(128);
});

it('resolves gradient stop colors from the SVG root without a stylesheet', async () => {
  const pixels = await rasterizeArtwork(
    `<svg viewBox="0 0 10 10" color="red">
      <defs><linearGradient id="paint">
        <stop stop-color="currentColor"/><stop offset="1" style="stop-color: currentColor"/>
      </linearGradient></defs>
      <rect width="10" height="10" fill="url(#paint)"/>
    </svg>`,
    10,
    10,
  );
  expect(pixel(pixels, 5, 5)).toEqual([255, 0, 0, 255]);
});

it('retains important inline declarations without a stylesheet', async () => {
  const pixels = await rasterizeArtwork(
    '<svg viewBox="0 0 10 10"><rect width="10" height="10" style="fill:red !important;fill:blue"/></svg>',
    10,
    10,
  );
  expect(pixel(pixels, 5, 5)).toEqual([255, 0, 0, 255]);
});

it('keeps physical lengths consistent when a stylesheet is added', async () => {
  for (const style of ['', '<style>rect { fill: red }</style>']) {
    const pixels = await rasterizeArtwork(
      `<svg viewBox="0 0 192 192">${style}<rect width="1in" height="72pt" fill="red"/></svg>`,
      48,
      48,
    );
    expect(pixel(pixels, 23, 23)).toEqual([255, 0, 0, 255]);
    expect(pixel(pixels, 24, 23)[3]).toBe(0);
  }
});

it('preserves both halves of a padded edge stroke after placement and rotation', async () => {
  const { svg, padding } = await prepareVector(`<svg viewBox="0 0 24 24">
    <path d="M0 0H24V24H0Z M8 8H16V16H8Z" fill="none" stroke="#000" stroke-width="1"/>
  </svg>`);
  const side = 192 * (1 + 2 * padding);
  const start = (240 - side) / 2;
  const pixels = await rasterizeArtwork(
    `<svg viewBox="0 0 240 240">
    <image x="${start}" y="${start}" width="${side}" height="${side}" preserveAspectRatio="none"
      href="${svgUrl(svg)}" transform="rotate(90 120 120)"/>
  </svg>`,
    240,
    240,
  );
  for (const edge of [24, 88, 152, 216]) {
    let coverage = 0;
    for (let y = edge - 8; y < edge + 8; y++) {
      coverage += (pixel(pixels, 120, y)[3] ?? 0) / 255;
    }
    expect(coverage).toBeCloseTo(8, 1);
  }
});

it('crops a nested raster to cover its frame before rotating the outer placement', async () => {
  const png = encodePng(Uint8Array.from([0, 255, 0, 255, 255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255]), 4, 1);
  const nested = `<svg viewBox="0 0 1024 1024"><image width="1024" height="1024"
    preserveAspectRatio="xMidYMid slice" href="data:image/png;base64,${encodeBase64(png)}"/></svg>`;
  const pixels = await rasterizeArtwork(
    `<svg viewBox="0 0 80 80"><image x="10" y="20" width="60" height="40"
    preserveAspectRatio="none" href="${svgUrl(nested)}" transform="rotate(90 40 40)"/></svg>`,
    80,
    80,
  );
  expect(pixel(pixels, 15, 40)[3]).toBe(0);
  expect(pixel(pixels, 40, 12)[0]).toBeGreaterThan(230);
  expect(pixel(pixels, 40, 67)[2]).toBeGreaterThan(230);
});

it('multiplies solid color alpha by paint opacity and preserves transparent fills', async () => {
  const pixels = await rasterizeArtwork(
    `<svg viewBox="0 0 10 10">
    <rect width="10" height="10" fill="transparent"/>
    <rect x="2" y="2" width="6" height="6" fill="#ff000080" fill-opacity=".5" stroke="rgba(0,255,0,.2)"/>
  </svg>`,
    100,
    100,
  );
  expect(pixel(pixels, 5, 5)).toEqual([0, 0, 0, 0]);
  expect(pixel(pixels, 50, 50)).toEqual([255, 0, 0, 64]);
  expect(pixel(pixels, 17, 50)).toEqual([0, 255, 0, 51]);
});

it('resolves percentage geometry in the embedded viewport before placement', async () => {
  const source = '<svg viewBox="0 0 10 10"><rect width="50%" height="100%" fill="#f00"/></svg>';
  const pixels = await rasterizeArtwork(
    `<svg viewBox="0 0 80 80"><image x="10" y="20" width="60" height="40"
    preserveAspectRatio="none" href="${svgUrl(source)}" transform="rotate(90 40 40)"/></svg>`,
    80,
    80,
  );
  expect(pixel(pixels, 40, 25)).toEqual([255, 0, 0, 255]);
  expect(pixel(pixels, 40, 55)[3]).toBe(0);
});

it('keeps percentage line endpoints in viewport units through preparation and painting', async () => {
  const svg = '<svg viewBox="0 0 64 64"><line x1="0" y1="50%" x2="64" y2="50%" stroke="red" stroke-width="4"/></svg>';
  const prepared = await prepareVector(svg);
  expect(prepared.svg).toBe(svg);
  const pixels = await rasterizeArtwork(prepared.svg, 64, 64);
  expect(pixel(pixels, 32, 32)).toEqual([255, 0, 0, 255]);
  expect(pixel(pixels, 32, 50)[3]).toBe(0);
});

it('applies descendant styles only inside their group and repeats pattern tiles', async () => {
  const pixels = await rasterizeArtwork(
    `<svg viewBox="0 0 32 32" fill="red">
    <style>g .mark { fill: url(#stripe) } .mark { fill: blue }</style>
    <defs>
      <g fill="green">
        <pattern id="tile" width="8" height="8" patternUnits="userSpaceOnUse">
          <rect width="4" height="8"/>
        </pattern>
      </g>
      <pattern id="stripe" href="#tile" fill="yellow"/>
    </defs>
    <g><rect class="mark" width="32" height="16"/></g>
    <rect class="mark" y="16" width="32" height="16"/>
  </svg>`,
    64,
    64,
  );
  expect(pixel(pixels, 18, 8)).toEqual([0, 128, 0, 255]);
  expect(pixel(pixels, 26, 8)[3]).toBe(0);
  expect(pixel(pixels, 18, 40)).toEqual([0, 0, 255, 255]);
});

it.each([
  { strokePosition: 'inside', edge: 12, hole: 38, clear: 8, center: 42 },
  { strokePosition: 'outside', edge: 8, hole: 42, clear: 12, center: 38 },
] as const)(
  'paints an $strokePosition stroke on the correct side of each contour',
  async ({ strokePosition, edge, hole, clear, center }) => {
    const svg = shapeSvg({
      type: 'path',
      viewBox: [0, 0, 100, 100],
      d: 'M10 10H90V90H10Z M40 40H60V60H40Z',
      strokePosition,
      paint: { fill: '#00f', stroke: '#f00', 'stroke-width': '4', 'fill-rule': 'evenodd' },
    });
    const pixels = await rasterizeArtwork(svg, 100, 100);
    expect(pixel(pixels, edge, 50)).toEqual([255, 0, 0, 255]);
    expect(pixel(pixels, hole, 50)).toEqual([255, 0, 0, 255]);
    expect(pixel(pixels, clear, 50)).toEqual(strokePosition === 'inside' ? [0, 0, 0, 0] : [0, 0, 255, 255]);
    expect(pixel(pixels, center, 50)).toEqual(strokePosition === 'inside' ? [0, 0, 0, 0] : [0, 0, 255, 255]);
  },
);
