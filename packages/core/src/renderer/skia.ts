// One lazily loaded runtime per Node process, browser window or render worker.
import type { CanvasKit } from '@open-pencil/canvaskit';

let binaryUrl: string | undefined;
let runtime: CanvasKit | undefined;
let loading: Promise<CanvasKit> | undefined;

/** Set the browser bundler's emitted WASM URL before the first render, including inside workers. */
export function configureSkia(url: string) {
  binaryUrl = url;
}

export function loadSkia(): Promise<CanvasKit> {
  return (loading ??= initialize(binaryUrl).then(
    (ck) => {
      runtime = ck;
      return ck;
    },
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  ));
}

export function getSkia(): CanvasKit {
  if (!runtime) {
    throw new Error('Load CanvasKit before drawing a frame.');
  }
  return runtime;
}

async function initialize(url: string | undefined) {
  const { getCanvasKit } = await import('@open-pencil/core/canvaskit');
  if (!url) {
    return getCanvasKit();
  }
  // Give Emscripten the asset URL so it can stream compilation and reuse
  // the browser's compiled module cache without a second, blob-backed copy.
  try {
    return await getCanvasKit({ locateFile: () => url });
  } catch (error) {
    throw new Error('The CanvasKit binary is unavailable or invalid.', { cause: error });
  }
}
