import { describe, expect, it } from 'vite-plus/test';

import { extractSvgElement, splitSvgElements } from '#recipe/svg-elements';

function artwork(body: string) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-8 -8 32 32">${body}</svg>`;
}

describe('reusable SVG elements', () => {
  it('persists generated IDs on the imported copy and resolves the same layers after a source reorder', () => {
    const gradient = '<defs><linearGradient id="ic-shape-1"><stop stop-color="red"/></linearGradient></defs>';
    const dot = '<circle id="dot" cx="4" cy="4" r="3"/>';
    const path = '<path aria-label="Peak" d="M0 10L5 0L10 10Z"/>';
    const group = '<g transform="translate(5 4)" style="fill:url(#ic-shape-1)">';
    const source = artwork(gradient + dot + group + path + '</g>');
    const imported = splitSvgElements(source);
    expect(imported?.elements.map(({ id, name }) => [id, name])).toEqual([
      ['ic-shape-2', 'Peak'],
      ['dot', 'dot'],
    ]);
    const namedPath = path.replace('<path', '<path id="ic-shape-2"');
    expect(imported?.svg).toBe(artwork(gradient + dot + group + namedPath + '</g>'));
    const reordered = artwork(gradient + group + namedPath + '</g>' + dot);
    const element = extractSvgElement(reordered, 'ic-shape-2');
    expect(element).toBe(imported?.elements[0]?.svg);
    expect(element).toContain('viewBox="-8 -8 32 32"');
    expect(element).toContain(group);
    expect(element).toContain(gradient);
    expect(element).not.toContain('<circle');
    expect(splitSvgElements(imported?.svg ?? '')).toEqual(imported);
  });

  it('can reference a single shape, but never assigns an implicit ID while resolving', () => {
    const source = artwork('<circle id="dot" r="4"/>');
    expect(extractSvgElement(source, 'dot')).toContain('id="dot"');
    expect(splitSvgElements(source)).toBeUndefined();
    expect(() => extractSvgElement(artwork('<circle r="4"/>'), 'ic-shape-1')).toThrow(/ic-shape-1.*not found/);
  });

  it.each([
    ['<defs><path id="dot" d="M0 0"/></defs><circle id="dot"/><rect/>', /duplicate.*dot/i],
    ['<defs><path id="dot" d="M0 0"/></defs><rect/>', /dot.*drawable/],
    ['<circle id="dot"/><rect/><script>alert(1)</script>', /script/],
    ['<circle id="dot"/><image href="https://example.invalid/image.png"/>', /external resource/i],
    ['<circle id="dot" fill="url(#missing)"/><rect/>', /resource/],
    ['<g opacity=".5"><circle id="dot"/><rect/></g>', /group effect/],
  ] as const)('requires a safe, unambiguous drawable in %s', (body, message) => {
    const source = artwork(body);
    expect(() => extractSvgElement(source, 'dot')).toThrow(message);
    expect(splitSvgElements(source)).toBeUndefined();
  });
});
