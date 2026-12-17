import { encodePng } from '@icon-studio/core/browser';
import { describe, expect, it } from 'vite-plus/test';

import { DefaultPreset, ShapeSvgs } from '#presets/presets';
import { readPaste } from '#studio/clipboard';
import { buildImportAction } from '#studio/import';
import { createStudioState, getLayers, studioReducer } from '#studio/state';

const Png = encodePng(Uint8Array.of(23, 45, 67, 255), 1, 1);
const Screenshot = new File([Png.slice()], 'image.png', { type: 'image/png' });

function paste(files: Array<File>, data: Record<string, string> = {}) {
  return readPaste({
    files: Object.assign(files, { item: (index: number) => files[index] ?? null }),
    types: Object.keys(data),
    getData: (type) => data[type] ?? '',
  });
}

describe('canvas paste', () => {
  it.each([
    ['text/plain', ShapeSvgs.circle],
    ['text/html', `<div>${ShapeSvgs.circle}</div>`],
    ['image/svg+xml', ShapeSvgs.circle],
  ])('keeps %s artwork editable when the clipboard also has a PNG', async (type, content) => {
    const files = await paste([Screenshot], { [type]: content });
    expect(files?.map((file) => file.content)).toEqual([ShapeSvgs.circle.trim()]);
  });

  it('adds multiple images as a single undo step without opening a copied project', async () => {
    const project = new File(['{}'], 'icon.json', { type: 'application/json' });
    const vector = new File([ShapeSvgs.spark], 'spark.svg', { type: 'image/svg+xml' });
    const files = await paste([Screenshot, project, vector]);
    expect(files?.map((file) => file.content)).toEqual([Png, ShapeSvgs.spark]);

    const blank = createStudioState(DefaultPreset);
    const next = studioReducer(blank, await buildImportAction(files ?? []));
    expect(getLayers(next).map((layer) => layer.name)).toEqual(['Image', 'Spark']);
    expect(next.selected).toBe(0);
    expect(getLayers(studioReducer(next, { type: 'undo' }))).toEqual([]);
  });

  it('leaves ordinary text and remote image URLs alone', () => {
    expect(paste([], { 'text/plain': 'Hello', 'text/html': '<img src="https://example.org/a.png">' })).toBeUndefined();
  });

  it('rejects unsafe SVG before importing any of the pasted layers', async () => {
    const script = new File(['<svg viewBox="0 0 32 32"><script>bad()</script></svg>'], 'bad.svg');
    await expect(paste([Screenshot, script])).rejects.toThrow(/script/);
  });
});
