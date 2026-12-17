import { importSvgLayers, MaxLayers, listSvgStyles, splitSvgLayers, validateSvg } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import sharp from 'sharp';
import { describe, expect, it } from 'vite-plus/test';

function svg(body: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="96" viewBox="8 0 64 48" fill="#2488cc">${body}</svg>`;
}

describe('splitSvgLayers', () => {
  it('preserves the rendered composition with nested transforms, inherited paint and a translucent stroke', async () => {
    const original = svg(`
      <g transform="translate(10 4)">
        <rect width="48" height="36"/>
        <g transform="scale(2)" stroke="#f90" stroke-width="2" fill="none">
          <path aria-label="Edge" opacity=".5" d="M2 5H28"/>
        </g>
        <circle id="Dot" cx="8" cy="10" r="4" fill="#222"/>
      </g>
    `);
    const layers = splitSvgLayers(original);
    expect(layers.map((layer) => layer.name)).toEqual(['Dot', 'Edge', 'Rectangle']);
    expect(layers.map((layer) => listSvgStyles(layer.svg).map((field) => field.value))).toEqual([
      ['#222'],
      ['#f90', '2'],
      ['#2488cc'],
    ]);
    const imported = importSvgLayers(original);
    expect(imported?.layers.map((part) => part.shape?.type)).toEqual(['ellipse', 'path', 'rectangle']);
    expect(imported?.layers[1]?.shape).toMatchObject({
      viewBox: [8, 0, 64, 48],
      viewport: [128, 96],
      transform: 'translate(10 4) scale(2)',
      paint: { fill: 'none', stroke: '#f90', 'stroke-width': '2', opacity: '0.5' },
    });
    const reference = await sharp(Buffer.from(original)).ensureAlpha().raw().toBuffer();
    for (const parts of [layers, imported?.layers ?? []]) {
      const inputs = parts.toReversed().map((layer) => ({ input: Buffer.from(layer.svg) }));
      const composed = await sharp({ create: { width: 128, height: 96, channels: 4, background: '#00000000' } })
        .composite(inputs)
        .raw()
        .toBuffer();
      expect(composed.length).toEqual(reference.length);
      expect(composed.every((sample, i) => Math.abs(sample - (reference[i] ?? 0)) <= 2)).toBe(true);
    }
  });

  it('converts single shapes, lines, and point lists without leaving an image reference', () => {
    const line = importSvgLayers(svg('<line x1="3" y1="1" x2="7" y2="9" stroke="red"/>'));
    expect(line?.layers[0]?.shape).toMatchObject({ type: 'path', d: 'M3 1L7 9', paint: { stroke: 'red' } });
    const artwork = importSvgLayers(
      svg(`
      <polygon points="4,0 8,8 0,8" style="fill-rule:evenodd; fill:#123"/>
      <polyline fill="none" stroke="white" points="0 0, 2 2, 4 0"/>
      <ellipse rx="2" ry="3" cx="5" cy="6"/>
    `),
    );
    expect(artwork?.layers.map((part) => part.shape)).toMatchObject([
      { type: 'ellipse', center: [5, 6], width: 4, height: 6 },
      { type: 'path', d: 'M0 0 2 2 4 0' },
      { type: 'path', d: 'M4 0 8 8 0 8Z', paint: { fill: '#123', 'fill-rule': 'evenodd' } },
    ]);
  });

  it('leaves shared effects and shapes with unsupported geometry intact', () => {
    expect(importSvgLayers(svg('<g opacity=".5"><circle r="5"/><rect width="10" height="12"/></g>'))).toBeUndefined();
    const rounded = importSvgLayers(svg('<rect width="20" height="15" rx="3" ry="1"/>'))?.layers[0];
    expect(rounded?.shape).toBeUndefined();
    expect(rounded?.svg).toContain('rx="3" ry="1"');
  });

  it('exposes one active fill per path and omits a stroke width with no stroke', () => {
    const layers = splitSvgLayers(
      svg(`
      <g style="fill: currentColor" stroke-width="1.5">
        <path d="M10 2h20v5Z"/>
        <path d="M10 8h20v5Z" fill="#ffa"/>
        <path d="M10 14h20v5Z" fill="#222" style="fill:#bbb" opacity=".4"/>
      </g>`),
    );
    expect(layers.map(({ svg }) => listSvgStyles(svg).map((field) => field.value))).toEqual([
      ['#bbb'],
      ['#ffa'],
      ['currentColor'],
    ]);
  });

  it('keeps only the referenced resources, including linked gradients and clip paths', async () => {
    const layers = splitSvgLayers(
      svg(`
      <defs>
        <linearGradient id="base"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>
        <linearGradient id="shade" href="#base"/>
        <clipPath id="crop"><path d="M10 10H20V20Z"/></clipPath>
        <mask id="unused"><circle r="30" fill="white"/></mask>
      </defs>
      <g clip-path="url(#crop)"><rect width="64" height="48" fill="url(#shade)"/></g>
      <line x1="8" x2="40" stroke="green" />
    `),
    );
    expect(layers.map(({ name }) => name)).toEqual(['Line', 'Rectangle']);
    const [line, rect] = layers;
    expect(line?.svg).not.toContain('<defs');
    expect(rect?.svg).toContain('id="base"');
    expect(rect?.svg).toContain('id="shade"');
    expect(rect?.svg).toContain('id="crop"');
    expect(rect?.svg).not.toContain('unused');
    for (const layer of layers) {
      const parsed = await Effect.runPromise(validateSvg(layer.svg, layer.name));
      expect(parsed.viewBox).toEqual({ minX: 8, minY: 0, width: 64, height: 48 });
    }
  });

  it.each([
    '<path d="M0 0H10V10Z"/>',
    '<g opacity=".5"><circle r="5"/><rect width="10" height="12"/></g>',
    '<style>path {fill: red}</style><rect/><path/>',
    '<rect/><circle/><image href="other.png"/>',
    '<rect/><circle/><script/>',
    '<rect/><circle/><g>',
    '<path/>'.repeat(MaxLayers + 1),
  ])('leaves indivisible or unsupported artwork intact', (body) => {
    expect(splitSvgLayers(svg(body))).toEqual([]);
  });
});
