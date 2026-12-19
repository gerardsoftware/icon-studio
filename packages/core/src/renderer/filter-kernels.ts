import { decodeBase64 } from '#recipe/encoding';
import { Kernels } from './kernels.generated.ts';
import type { PixelBuffer, PixelRect, Surface } from './pixel-buffer.ts';

// This package also builds without the DOM library. Keep this binding local
// to the synchronous filter passes. Views expire at the next scratch call.
interface Filters {
  memory: { buffer: ArrayBuffer; grow(pages: number): number };
  __heap_base: { value: number };
  blur(...args: Array<number>): void;
  ring(...args: Array<number>): void;
  resize(...args: Array<number>): void;
}

type FilterModule = { readonly module: unique symbol };
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => FilterModule;
  Instance: new (module: FilterModule) => { exports: Filters };
};

function instantiate() {
  return new WebAssembly.Instance(new WebAssembly.Module(decodeBase64(Kernels))).exports;
}
const MaxSharedBytes = 16 * 1024 * 1024;
let shared: Filters | undefined;
function scratch(bytes: number) {
  const filters = bytes > MaxSharedBytes ? instantiate() : (shared ??= instantiate());
  const start = filters.__heap_base.value;
  const { memory } = filters;
  const extra = bytes + start - memory.buffer.byteLength;
  if (extra > 0) {
    memory.grow(Math.ceil(extra / 65_536));
  }
  return { filters, start, buffer: memory.buffer };
}

/** The blur, contour and packing passes run synchronously, one at a time.
 * No caller may retain a view over this storage after starting the next pass. */
export function filterWorkspace(bytes: number) {
  if (bytes > MaxSharedBytes) {
    return { buffer: new ArrayBuffer(bytes), start: 0 };
  }
  const { buffer, start } = scratch(bytes);
  return { buffer, start };
}

export function blurChannels(
  data: Float32Array,
  width: number,
  channels: 1 | 4,
  rect: PixelRect,
  weights: Float32Array | undefined,
  boxes: ReadonlyArray<number>,
) {
  const cols = rect.x1 - rect.x0,
    rows = rect.y1 - rect.y0;
  const stride = cols * channels;
  // The kernel uses two padded scanlines. Exact convolution has at most
  // nine taps on either side, and computes up to three extra tail values.
  const pad = 128;
  const { filters, start, buffer } = scratch(
    (stride * rows + 2 * Math.max(cols, rows) * channels + pad + (weights?.length ?? 0)) * 4,
  );
  const ptr = start + (weights?.byteLength ?? 0);
  if (weights) {
    new Float32Array(buffer, start, weights.length).set(weights);
  }
  const pixels = new Float32Array(buffer, ptr, stride * rows);
  const from = (rect.y0 * width + rect.x0) * channels;
  if (width === cols) {
    pixels.set(data.subarray(from, from + pixels.length));
  } else {
    for (let y = 0; y < rows; y++) {
      const at = from + y * width * channels;
      pixels.set(data.subarray(at, at + stride), y * stride);
    }
  }
  filters.blur(
    ptr,
    cols,
    rows,
    channels,
    weights ? (weights.length - 1) / 2 : 0,
    start,
    boxes[0] ?? 0,
    boxes[1] ?? 0,
    boxes[2] ?? 0,
  );
  if (width === cols) {
    data.set(pixels, from);
  } else {
    for (let y = 0; y < rows; y++) {
      data.set(pixels.subarray(y * stride, (y + 1) * stride), from + y * width * channels);
    }
  }
}

export function shadowRing(
  alpha: Float32Array,
  side: number,
  x: number,
  y: number,
  outside: Float32Array,
  stride: number,
  reach: number,
  offsets: Int32Array,
  fx: Float64Array,
  fy: Float64Array,
) {
  const height = outside.length / stride;
  const satBytes = (stride + 1) * (height + 1) * 8;
  const { filters, start, buffer } = scratch(
    satBytes + fx.byteLength + fy.byteLength + offsets.byteLength + outside.byteLength + alpha.byteLength,
  );
  const px = start + satBytes,
    py = px + fx.byteLength,
    po = py + fy.byteLength,
    mask = po + offsets.byteLength,
    plane = mask + outside.byteLength;
  new Float64Array(buffer, px, fx.length).set(fx);
  new Float64Array(buffer, py, fy.length).set(fy);
  new Int32Array(buffer, po, offsets.length).set(offsets);
  new Float32Array(buffer, mask, outside.length).set(outside);
  const samples = new Float32Array(buffer, plane, alpha.length);
  samples.set(alpha);
  filters.ring(mask, stride, height, po, px, py, offsets.length, reach, plane, side, x, y, start);
  alpha.set(samples);
}

interface Weights {
  readonly starts: Int32Array;
  readonly counts: Int32Array;
  readonly weights: Float32Array;
  readonly taps: number;
}

/** Keep the horizontal intermediate in a rolling window, and copy out at most 32 rows at once. */
export function resizeRgba(source: PixelBuffer, target: Surface, x: Weights, y: Weights) {
  const { width, height } = target;
  const rows = Math.min(height, 32);
  const axisBytes = (axis: Weights) => axis.starts.byteLength + axis.counts.byteLength + axis.weights.byteLength;
  const pixels = source.width * source.height * 4;
  if (pixels !== source.data.length) {
    throw new Error('Invalid RGBA source dimensions');
  }
  const { filters, start, buffer } = scratch(
    pixels + axisBytes(x) + axisBytes(y) + (source.width + width * (y.taps + rows)) * 16,
  );
  new Uint8Array(buffer, start, pixels).set(source.data);
  function writeWeights(offset: number, axis: Weights) {
    new Int32Array(buffer, offset, axis.starts.length).set(axis.starts);
    offset += axis.starts.byteLength;
    new Int32Array(buffer, offset, axis.counts.length).set(axis.counts);
    offset += axis.counts.byteLength;
    new Float32Array(buffer, offset, axis.weights.length).set(axis.weights);
  }
  const horizontal = start + pixels;
  const vertical = horizontal + axisBytes(x);
  const workspace = vertical + axisBytes(y);
  const output = workspace + (source.width + width * y.taps) * 16;
  writeWeights(horizontal, x);
  writeWeights(vertical, y);
  const band = new Float32Array(buffer, output, rows * width * 4);
  for (let row = 0; row < height; row += rows) {
    const end = Math.min(row + rows, height);
    filters.resize(
      start,
      source.width,
      width,
      height,
      horizontal,
      x.taps,
      vertical,
      y.taps,
      workspace,
      output,
      row,
      end,
    );
    target.data.set(band.subarray(0, (end - row) * width * 4), row * width * 4);
  }
}
