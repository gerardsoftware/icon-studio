import { encodeBase64 } from '@icon-studio/core/browser';
import { describe, expect, it } from 'vite-plus/test';

import { getPreviewSize } from '#studio/hooks';
import { ImageCache, measureInkBounds, readSourceBytes, resolveSource } from '#studio/layer-art';
import type { FileContent } from '#studio/state';

const BareSvg = '<svg width="200" height="100"><rect width="200" height="100"/></svg>';
const SvgNamespace = 'xmlns="http://www.w3.org/2000/svg"';
/** A PNG header with an IHDR of 64 × 32: enough for size reads. */
const PngHeader = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 64, 0, 0, 0, 32,
]);
const NoFiles = new Map<string, FileContent>();

function measure(src: string, files: ReadonlyMap<string, FileContent> = NoFiles) {
  const source = resolveSource(files, src);
  return source && new ImageCache(() => {}).measure(source);
}

function readText(src: string, files: ReadonlyMap<string, FileContent> = NoFiles) {
  const source = resolveSource(files, src);
  return source && new TextDecoder().decode(readSourceBytes(source));
}

describe('resolveSource', () => {
  it('reads inline SVG markup, adding the namespace a browser needs to decode it', () => {
    expect(readText(`  ${BareSvg}`)).toContain(SvgNamespace);
    expect(measure(BareSvg)).toEqual({ width: 200, height: 100 });
  });

  it('reads SVG files without a namespace the same way', () => {
    const files = new Map<string, FileContent>([['art.svg', BareSvg]]);

    expect(readText('./art.svg', files)).toContain(SvgNamespace);
    expect(measure('art.svg', files)).toEqual({ width: 200, height: 100 });
  });

  it('reads base64 and percent-encoded data URLs', () => {
    const png = `data:image/png;base64,${encodeBase64(PngHeader)}`;
    const svg = `data:image/svg+xml,${encodeURIComponent(BareSvg)}`;

    expect(resolveSource(NoFiles, png)?.mimeType).toBe('image/png');
    expect(measure(png)).toEqual({ width: 64, height: 32 });
    expect(readText(svg)).toContain(SvgNamespace);
    expect(measure(svg)).toEqual({ width: 200, height: 100 });
  });

  it('adds width and height from viewBox onto SVGs missing explicit dimensions', () => {
    const viewBoxOnly =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><circle cx="512" cy="512" r="200"/></svg>';
    const files = new Map<string, FileContent>([['accent.svg', viewBoxOnly]]);
    const text = readText('accent.svg', files);

    expect(text).toContain('width="1024"');
    expect(text).toContain('height="1024"');
    expect(measure('accent.svg', files)).toEqual({ width: 1024, height: 1024 });
  });

  it('names nothing for a missing file', () => {
    expect(resolveSource(NoFiles, 'missing.svg')).toBeUndefined();
  });

  it('skips malformed data URLs instead of throwing during measure or load', () => {
    for (const src of ['data:image/svg+xml;base64,%%%', 'data:;base64,%%%']) {
      const malformed = resolveSource(NoFiles, src);
      expect(malformed).toBeDefined();
      if (!malformed) {
        return;
      }
      const cache = new ImageCache(() => {});
      expect(cache.measure(malformed)).toEqual({ width: 0, height: 0 });
      expect(cache.get(malformed)).toBeNull();
      expect(cache.getInk(malformed)).toBe('empty');
    }
  });
});

describe('measureInkBounds', () => {
  it('returns empty only when every pixel is transparent', () => {
    const blank = new Uint8ClampedArray(4 * 4 * 4);
    expect(measureInkBounds(blank, 4)).toBe('empty');
  });

  it('boxes faint overlays whose alpha stays between 1 and 8', () => {
    const faint = new Uint8ClampedArray(4 * 4 * 4);
    faint[(1 * 4 + 2) * 4 + 3] = 4;
    expect(measureInkBounds(faint, 4)).toEqual({ left: 0.5, top: 0.25, width: 0.25, height: 0.25 });
  });

  it('prefers strong pixels over faint antialias fringes when present', () => {
    const mixed = new Uint8ClampedArray(4 * 4 * 4);
    mixed[(0 * 4 + 0) * 4 + 3] = 3;
    mixed[(2 * 4 + 1) * 4 + 3] = 200;
    expect(measureInkBounds(mixed, 4)).toEqual({ left: 0.25, top: 0.5, width: 0.25, height: 0.25 });
  });
});

describe('canvas preview size', () => {
  it('uses CSS pixels during a high-DPI drag and restores device pixels on release', () => {
    expect(getPreviewSize(896, 448)).toBe(448);
    expect(getPreviewSize(896)).toBe(896);
    expect(getPreviewSize(448, 448)).toBe(448);
    expect(getPreviewSize(400, 800)).toBe(getPreviewSize(400));
    expect(getPreviewSize(890, 445)).toBe(448);
  });

  it('covers display pixels at normal and high zoom', () => {
    expect(getPreviewSize(448)).toBe(448);
    expect(getPreviewSize(896)).toBe(896);
    expect(getPreviewSize(1000)).toBe(1024);
    expect(getPreviewSize(2688)).toBe(2688);
  });
});
