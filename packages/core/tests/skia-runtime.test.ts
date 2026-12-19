import { expect, it } from 'vite-plus/test';

import { configureSkia, getSkia, loadSkia } from '#renderer/skia';

it('shares one Skia load and retries after an offline asset request returns HTML', async () => {
  configureSkia('data:text/html,offline');
  const loading = loadSkia();
  expect(loadSkia()).toBe(loading);
  await expect(loading).rejects.toThrow('CanvasKit binary is unavailable');
  expect(getSkia).toThrow('Load CanvasKit');

  // Node resolves the installed binary without a browser URL.
  configureSkia('');
  const [first, second] = await Promise.all([loadSkia(), loadSkia()]);
  expect(first).toBe(second);
  expect(getSkia()).toBe(first);
});
