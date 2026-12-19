import sharp from 'sharp';
import { describe, expect, it } from 'vite-plus/test';

import { prepareVector } from '#renderer/open-pencil';

interface Artwork {
  readonly svg: string;
  /** The same drawing nested on a canvas padded by `padding` on each edge, with its overflow visible. */
  readonly reference: (padding: number) => string;
}

function artwork(body: string, { width = 100, height = 100, viewBox = '0 0 100 100', root = '' } = {}): Artwork {
  const namespaces = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
  return {
    svg: `<svg ${namespaces} width="${width}" height="${height}" viewBox="${viewBox}"${root}>${body}</svg>`,
    reference: (padding) =>
      `<svg ${namespaces} width="${width * (1 + 2 * padding)}" height="${height * (1 + 2 * padding)}">` +
      `<svg x="${width * padding}" y="${height * padding}" width="${width}" height="${height}" ` +
      `viewBox="${viewBox}" overflow="visible"${root}>${body}</svg></svg>`,
  };
}

const RasterSize = 256;

function rasterize(svg: string) {
  return sharp(Buffer.from(svg)).resize(RasterSize, RasterSize, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
}

/** The share of pixels where any channel differs by more than an anti-aliasing step. */
async function differingShare(actual: string, expected: string) {
  const [a, b] = await Promise.all([rasterize(actual), rasterize(expected)]);
  const pixels = a.length / 4;
  const differing = Array.from({ length: pixels }).filter((_, pixel) =>
    [0, 1, 2, 3].some((channel) => Math.abs((a[pixel * 4 + channel] ?? 0) - (b[pixel * 4 + channel] ?? 0)) > 64),
  ).length;
  return differing / pixels;
}

async function expectExpanded(art: Artwork) {
  const prepared = await prepareVector(art.svg);
  expect(prepared.padding).toBeGreaterThan(0);
  expect(prepared.svg).not.toBe(art.svg);
  expect(await differingShare(prepared.svg, art.reference(prepared.padding))).toBeLessThan(0.002);
  return prepared;
}

describe('prepareVector', () => {
  it('pads a centered edge stroke uniformly and keeps the original box in place', async () => {
    const ring = artwork('<circle cx="50" cy="50" r="50" fill="none" stroke="#f00" stroke-width="10"/>');
    const prepared = await expectExpanded(ring);
    expect(prepared.padding).toBe(0.05);
    expect(prepared.svg).toMatch(/^<svg [^>]*width="110" height="110"/);
  });

  it('maps viewBox units, offsets, and letterboxing onto the padded canvas', async () => {
    const art = artwork(
      '<rect x="10" y="10" width="24" height="24" rx="4" fill="#08f" stroke="#000" stroke-width="3"/>' +
        '<path d="M8 30 L34 10" stroke="#f80" stroke-width="2" stroke-linecap="square"/>',
      { width: 200, height: 100, viewBox: '10 10 24 24' },
    );
    const prepared = await expectExpanded(art);
    const grow = 1 + 2 * prepared.padding;
    expect(prepared.svg).toMatch(new RegExp(`^<svg [^>]*width="${200 * grow}" height="${100 * grow}"`));
  });

  it('exports fills, gradients, transforms, opacity, and even-odd holes as they draw', async () => {
    await expectExpanded(
      artwork(
        '<defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#f00"/>' +
          '<stop offset="1" stop-color="#00f" stop-opacity=".5"/></linearGradient></defs>' +
          '<path fill-rule="evenodd" fill="url(#g)" d="M0 0h100v100H0z M25 25h50v50H25z"/>' +
          '<g opacity=".6" transform="rotate(20 50 50)"><rect x="30" y="30" width="40" height="40" fill="#0a0" ' +
          'stroke="#000" stroke-width="12" stroke-linejoin="round"/></g>' +
          '<polyline points="0,100 50,60 100,100" fill="none" stroke="#000" stroke-width="8"/>',
      ),
    );
  });

  it('leaves artwork that stays inside its box unchanged', async () => {
    const inside = artwork('<rect x="10" y="10" width="80" height="80" fill="#f00" stroke="#000" stroke-width="4"/>');
    expect(await prepareVector(inside.svg)).toEqual({ svg: inside.svg, padding: 0 });
  });

  it('measures curved fills and inherited strokes before ruling out overflow', async () => {
    await expectExpanded(artwork('<path d="M10 50 C10 -50 90 -50 90 50 Z"/>'));
    await expectExpanded(
      artwork('<g stroke="red" stroke-width="0"><circle cx="50" cy="50" r="50" stroke-width="8"/></g>'),
    );
  });

  it('keeps clip paths, so clipped strokes add no padding', async () => {
    const clipped = artwork(
      '<clipPath id="c"><rect width="100" height="100"/></clipPath>' +
        '<g clip-path="url(#c)"><circle cx="50" cy="50" r="50" fill="none" stroke="#f00" stroke-width="20"/></g>',
    );
    expect(await prepareVector(clipped.svg)).toEqual({ svg: clipped.svg, padding: 0 });

    const partial = artwork(
      '<clipPath id="c"><rect x="-20" y="-20" width="140" height="70"/></clipPath>' +
        '<circle cx="50" cy="50" r="50" fill="none" stroke="#f00" stroke-width="20" clip-path="url(#c)"/>',
    );
    // The stroke reaches 10% past the left, right, and top edges; OpenPencil measures a clip by its box, which reaches 20%.
    expect((await expectExpanded(partial)).padding).toBeGreaterThanOrEqual(0.1);
  });

  it('keeps an intentional root clip', async () => {
    const art = artwork('<circle cx="50" cy="50" r="50" fill="none" stroke="#f00" stroke-width="10"/>', {
      root: ' overflow="hidden"',
    });
    expect(await prepareVector(art.svg)).toEqual({ svg: art.svg, padding: 0 });
  });

  it('draws on a transparent background', async () => {
    const prepared = await prepareVector(
      artwork('<rect width="100" height="100" stroke="#000" stroke-width="10"/>').svg,
    );
    const { data } = await sharp(Buffer.from(prepared.svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
  });

  it.each([
    ['a mask', '<mask id="m"><rect width="100" height="50" fill="#fff"/></mask><g mask="url(#m)">', '</g>'],
    ['a filter', '<filter id="f"><feGaussianBlur stdDeviation="2"/></filter><g filter="url(#f)">', '</g>'],
    ['a stylesheet', '<style>circle { stroke: blue }</style><g>', '</g>'],
    ['dashes', '<g stroke-dasharray="4 4">', '</g>'],
    ['a custom miter limit', '<g style="stroke-miterlimit: 10">', '</g>'],
    ['a nested viewport', '<svg width="100" height="100" viewBox="0 0 50 50">', '</svg>'],
    [
      'an even-odd clip rule',
      '<clipPath id="c"><rect width="200" height="200" clip-rule="evenodd"/></clipPath><g clip-path="url(#c)">',
      '</g>',
    ],
  ])('returns SVGs with %s unchanged', async (_, open, close) => {
    const art = artwork(`${open}<circle cx="50" cy="50" r="50" fill="none" stroke="#f00" stroke-width="10"/>${close}`);
    expect(await prepareVector(art.svg)).toEqual({ svg: art.svg, padding: 0 });
  });

  it('ignores editor metadata in other namespaces', async () => {
    const art = artwork(
      '<sodipodi:namedview pagecolor="#fff"/><metadata><rdf:RDF><cc:Work/></rdf:RDF></metadata>' +
        '<circle cx="50" cy="50" r="50" fill="none" stroke="#f00" stroke-width="10"/>',
      {
        root:
          ' xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"' +
          ' xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:cc="http://creativecommons.org/ns#"',
      },
    );
    await expectExpanded(art);
  });
});
