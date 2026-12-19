import { afterEach, expect, it, vi } from 'vite-plus/test';

import { ImageCache, resolveSource } from '#studio/layer-art';

const OutlineSvg =
  '<svg viewBox="0 0 24 24"><path d="M8 0H24V24H0V8H8V16H16V8H8Z" fill="none" stroke="#000" stroke-width="1"/></svg>';

function outline() {
  const source = resolveSource(new Map(), OutlineSvg);
  if (!source) {
    throw new Error('Expected inline SVG');
  }
  return source;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('measures and hits the complete stroke while preserving the original layer size', async () => {
  const ready = Promise.withResolvers<void>();
  const cache = new ImageCache(ready.resolve);
  const source = outline();
  try {
    cache.get(source);
    await ready.promise;
    expect(cache.measure(source)).toEqual({ width: 24, height: 24 });
    const ink = cache.getInk(source);
    if (!ink || ink === 'empty') {
      throw new Error('Expected visible ink');
    }
    expect(ink.left).toBeCloseTo(-0.5 / 24, 2);
    expect(ink.top).toBeCloseTo(-0.5 / 24, 2);
    expect(ink.left + ink.width).toBeCloseTo(24.5 / 24, 2);
    expect(cache.paints(source, -0.25 / 24, 0.5)).toBe(true);
    expect(cache.paints(source, 1 + 0.25 / 24, 0.5)).toBe(true);
    expect(cache.paints(source, -0.04, 0.5)).toBe(false);
    expect(cache.paints(source, 0.5, 0.5)).toBe(false);
    const box = cache.rotatedBounds(source, { x: 0, y: 0, scale: 100, rotation: 90 });
    expect(box?.width).toBeGreaterThan(1);
  } finally {
    cache.dispose();
  }
});

it('ignores stale paint errors after a StrictMode remount', async () => {
  const pending = Promise.withResolvers<{ rgba: Uint8ClampedArray }>();
  const started = Promise.withResolvers<void>();
  const paint = vi.fn(() => {
    started.resolve();
    return pending.promise;
  });
  const ready = vi.fn();
  const cache = new ImageCache(ready, paint);
  const source = outline();
  cache.get(source);
  await started.promise;
  cache.dispose();
  pending.reject(new Error('cancelled'));
  await pending.promise.catch(() => {});
  expect(ready).not.toHaveBeenCalled();
  expect(cache.getInk(source)).toBeNull();
});

it('retries a probe after the worker recovers without marking the layer empty', async () => {
  const source = outline();
  const ready = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<void>();
  let attempts = 0;
  const cache = new ImageCache(ready.resolve, async (_svg, size) => {
    if (++attempts === 1) {
      failed.resolve();
      throw new Error('worker unavailable');
    }
    return { rgba: new Uint8ClampedArray(4 * size * size).fill(255) };
  });
  try {
    cache.get(source);
    await failed.promise;
    await vi.waitFor(() => {
      cache.get(source);
      expect(attempts).toBe(2);
    });
    await ready.promise;
    expect(cache.getInk(source)).toMatchObject({ width: expect.any(Number) });
  } finally {
    cache.dispose();
  }
});
