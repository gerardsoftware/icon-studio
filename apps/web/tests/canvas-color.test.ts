import { describe, expect, it } from 'vite-plus/test';

import { canvasPixel, centerColor, LensPixels } from '#studio/canvas-color';

const Viewport = { left: 320, top: 80, width: 800, height: 600 };
const Preview = { width: 1024, height: 1024 };

describe('canvas eyedropper', () => {
  it('reports the exact center pixel even when all surrounding colors differ', () => {
    const data = new Uint8ClampedArray(LensPixels * LensPixels * 4).fill(255);
    const index = ((LensPixels * LensPixels - 1) / 2) * 4;
    const image = { width: LensPixels, height: LensPixels, data };
    data.set([0, 39, 170, 255], index);
    expect(centerColor(image)).toBe('#0027AA');
    data.set([0, 0, 0, 255], index);
    expect(centerColor(image)).toBe('#000000');
    data[index + 3] = 0;
    expect(centerColor(image)).toBeNull();
  });

  it('maps the first and last visible pixels without sampling past the edges', () => {
    const bounds = { left: 520, top: 180, width: 400, height: 400 };
    expect(canvasPixel(bounds, Viewport, Preview, 520, 180)).toEqual({ x: 0, y: 0 });
    expect(canvasPixel(bounds, Viewport, Preview, 919.99, 579.99)).toEqual({ x: 1023, y: 1023 });
    expect(canvasPixel(bounds, Viewport, Preview, 920, 580)).toBeNull();
    expect(canvasPixel(bounds, Viewport, Preview, 510, 200)).toBeNull();
  });

  it('samples the correct region when zoomed and panned under a side panel', () => {
    const zoomed = { left: -400, top: -200, width: 1600, height: 1600 };
    expect(canvasPixel(zoomed, Viewport, Preview, 400, 200)).toEqual({ x: 512, y: 256 });
    expect(canvasPixel(zoomed, Viewport, Preview, 300, 200)).toBeNull();
    expect(canvasPixel(zoomed, Viewport, Preview, 400, 700)).toBeNull();
  });
});
