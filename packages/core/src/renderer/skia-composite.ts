import type { Blender, Canvas, CanvasKit, ImageInfo, MallocObj, Paint, TypedArray } from '@open-pencil/canvaskit';

import type { BlendMode } from '#recipe/schema';
import { filterWorkspace } from './filter-kernels.ts';
import { gradientLine } from './gradient.ts';
import type { LinearGradient } from './gradient.ts';
import { getFullRect, parseColor } from './pixel-buffer.ts';
import type { PixelRect, Placement, Surface } from './pixel-buffer.ts';
import { getSkia } from './skia.ts';

export type CompositeOperation =
  | BlendMode
  | 'destination-in'
  | 'destination-out'
  | 'source-atop'
  | 'source-in'
  | 'copy';

const Modes = {
  normal: 'SrcOver',
  multiply: 'Multiply',
  screen: 'Screen',
  overlay: 'Overlay',
  darken: 'Darken',
  lighten: 'Lighten',
  'color-dodge': 'ColorDodge',
  'color-burn': 'ColorBurn',
  'hard-light': 'HardLight',
  difference: 'Difference',
  exclusion: 'Exclusion',
  hue: 'Hue',
  saturation: 'Saturation',
  color: 'Color',
  luminosity: 'Luminosity',
  'plus-lighter': 'Plus',
  'destination-in': 'DstIn',
  'destination-out': 'DstOut',
  'source-atop': 'SrcATop',
  'source-in': 'SrcIn',
  copy: 'Src',
} as const satisfies Record<Exclude<CompositeOperation, 'soft-light'>, keyof CanvasKit['BlendMode']>;

const BytesPerPixel = 4 * Float32Array.BYTES_PER_ELEMENT;
// Half-megabyte bands bound Skia's temporary image copy and destination.
// Preserve gradient band origins because translation affects shader rounding.
const BandPixels = 32 * 1024;
const GradientBandPixels = 256 * 1024;
const MaxScratchFloats = BandPixels * 4;

interface CachedPaints {
  readonly standard: Paint;
  softLight?: Paint;
}

const SoftLightBlenders = new WeakMap<CanvasKit, Blender>();
const BandScratchMemory = new WeakMap<CanvasKit, { ptr: MallocObj; floats: number }>();
const CompositePaints = new WeakMap<CanvasKit, CachedPaints>();

export function fillSolid(surface: Surface, color: string) {
  const rgba = getSkia().Color4f(...parseColor(color));
  drawRepeatedRow(surface, (canvas) => canvas.clear(rgba));
}

export function fillLinearGradient(surface: Surface, gradient: LinearGradient, canvas: Placement) {
  const stops = gradient.stops.toSorted((a, b) => a.offset - b.offset);
  if (!stops.length || !canvas.width) {
    return;
  }
  const ck = getSkia();
  const { start, stop } = gradientLine(gradient.angle);
  const cx = canvas.x + canvas.width / 2;
  const cy = canvas.y + canvas.height / 2;
  const dx = ((stop.x - start.x) * canvas.width) / 2;
  const dy = ((stop.y - start.y) * canvas.width) / 2;
  // Interpolate away from transparent black to avoid cancellation near the
  // transparent end. Keep coincident stops in order for exact boundary samples.
  const colors = stops.map(({ color }) => ck.Color4f(...parseColor(color)));
  const positions = stops.map(({ offset }) => offset);
  const reverse = colors.length === 2 && colors[1]?.[3] === 0 && positions[0] !== positions[1];
  const direction = reverse ? -1 : 1;
  const premultiplyBeforeInterpolation = 1;
  const shader = ck.Shader.MakeLinearGradient(
    [cx - direction * dx, cy - direction * dy],
    [cx + direction * dx, cy + direction * dy],
    reverse ? colors.reverse() : colors,
    reverse ? positions.reverse().map((offset) => 1 - offset) : positions,
    ck.TileMode.Clamp,
    undefined,
    premultiplyBeforeInterpolation,
    ck.ColorSpace.SRGB,
  );
  const paint = new ck.Paint();
  try {
    paint.setShader(shader);
    paint.setBlendMode(ck.BlendMode.Src);
    if (dy === 0) {
      drawRepeatedRow(surface, (band) => band.drawPaint(paint));
      return;
    }
    drawBands(
      surface,
      getFullRect(surface),
      (band, y) => {
        band.translate(0, -y);
        band.drawPaint(paint);
      },
      dx === 0,
      false,
      GradientBandPixels,
    );
  } finally {
    paint.delete();
    shader.delete();
  }
}

export function composite(
  target: Surface,
  source: Surface,
  operation: CompositeOperation,
  alpha = 1,
  rect?: PixelRect,
) {
  const replace = operation === 'copy' || operation === 'source-in';
  if (alpha <= 0 && !replace && operation !== 'destination-in') {
    return;
  }
  const x0 = Math.max(0, rect?.x0 ?? 0);
  const y0 = Math.max(0, rect?.y0 ?? 0);
  const x1 = Math.min(target.width, rect?.x1 ?? target.width);
  const y1 = Math.min(target.height, rect?.y1 ?? target.height);
  if (x1 <= x0 || y1 <= y0) {
    return;
  }

  // Copy and source-in replace the whole frame for any nonempty source bounds.
  const bounds = replace ? getFullRect(target) : { x0, y0, x1, y1 };
  const width = bounds.x1 - bounds.x0;
  const ck = getSkia();
  if (alpha <= 0) {
    clearRect(target, bounds);
  } else {
    // Use strided direct access whenever the band is wider than half the surface:
    // one bulk copy transfers fewer bytes than row-packing plus Skia's copy.
    const strided = width < target.width && source.width === target.width && width * 2 > target.width;
    const packed = width === source.width || strided ? undefined : getPackedRowScratch(width * bandHeight(bounds) * 4);
    const paint = getCompositePaint(ck, operation, alpha);
    const srcRowBytes = (width === source.width || strided ? source.width : width) * BytesPerPixel;
    drawBands(
      target,
      bounds,
      (canvas, y, info, memory, targetStrided) => {
        const offset = (y * source.width + bounds.x0) * 4;
        const spanFloats = targetStrided
          ? ((info.height - 1) * source.width + info.width) * 4
          : info.width * info.height * 4;
        const pixels = packed ?? source.data.subarray(offset, offset + spanFloats);
        if (packed) {
          readRows(source, offset, info, packed);
        }
        const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, spanFloats * Float32Array.BYTES_PER_ELEMENT);
        const image = ck.MakeImage(info, bytes, srcRowBytes);
        if (!image) {
          throw new Error('Could not create the Skia layer image.');
        }
        try {
          if (operation !== 'copy') {
            if (targetStrided) {
              memory.toTypedArray().set(target.data.subarray(offset, offset + spanFloats));
            } else {
              readRows(target, offset, info, memory.toTypedArray());
            }
          }
          canvas.drawImage(image, 0, 0, paint);
        } finally {
          image.delete();
        }
      },
      false,
      strided,
    );
  }

  // A narrow destination-in mask clears its exterior. Full-width row ranges
  // instead leave the rows above and below the range untouched.
  if (operation === 'destination-in' && width !== target.width) {
    const stride = target.width * 4;
    target.data.fill(0, 0, y0 * stride);
    for (let y = y0; y < y1; y++) {
      target.data.fill(0, y * stride, y * stride + x0 * 4);
      target.data.fill(0, y * stride + x1 * 4, (y + 1) * stride);
    }
    target.data.fill(0, y1 * stride);
  }
}

// CanvasKit's raster SoftLight differs from the W3C curve on translucent
// colors. Evaluate the curve in straight RGB, then compose premultiplied RGBA.
const SoftLight = `
  float channel(float b, float s) {
    if (s <= 0.5) return b - (1 - 2*s) * b * (1 - b);
    float d = b <= 0.25 ? ((16*b - 12)*b + 4)*b : sqrt(b);
    return b + (2*s - 1) * (d - b);
  }
  half4 main(half4 src, half4 dst) {
    if (src.a == 0) return dst;
    if (dst.a == 0) return src;
    float3 s = src.rgb / src.a;
    float3 b = dst.rgb / dst.a;
    float3 rgb = float3(channel(b.r, s.r), channel(b.g, s.g), channel(b.b, s.b));
    return src * (1 - dst.a) + dst * (1 - src.a) + half4(rgb, 1) * (src.a * dst.a);
  }
`;

function getSoftLightBlender(ck: CanvasKit): Blender {
  const existing = SoftLightBlenders.get(ck);
  if (existing) {
    return existing;
  }
  const effect = ck.RuntimeEffect.MakeForBlender(SoftLight);
  if (!effect) {
    throw new Error('Could not compile the Skia soft light blender.');
  }
  try {
    const blender = effect.makeBlender([]);
    SoftLightBlenders.set(ck, blender);
    return blender;
  } finally {
    effect.delete();
  }
}

function getCompositePaint(ck: CanvasKit, operation: CompositeOperation, alpha: number): Paint {
  let entry = CompositePaints.get(ck);
  if (!entry) {
    entry = { standard: new ck.Paint() };
    CompositePaints.set(ck, entry);
  }
  if (operation === 'soft-light') {
    if (!entry.softLight) {
      const paint = new ck.Paint();
      paint.setBlender(getSoftLightBlender(ck));
      entry.softLight = paint;
    }
    entry.softLight.setAlphaf(alpha);
    return entry.softLight;
  }
  entry.standard.setBlendMode(ck.BlendMode[Modes[operation]]);
  entry.standard.setAlphaf(alpha);
  return entry.standard;
}

function clearRect(target: Surface, bounds: PixelRect) {
  const width = bounds.x1 - bounds.x0;
  if (width === target.width) {
    target.data.fill(0, bounds.y0 * target.width * 4, bounds.y1 * target.width * 4);
    return;
  }
  const stride = target.width * 4;
  const start = bounds.x0 * 4;
  const end = bounds.x1 * 4;
  for (let y = bounds.y0; y < bounds.y1; y++) {
    const row = y * stride;
    target.data.fill(0, row + start, row + end);
  }
}

function getPackedRowScratch(floats: number): Float32Array {
  const { buffer, start } = filterWorkspace(floats * Float32Array.BYTES_PER_ELEMENT);
  return new Float32Array(buffer, start, floats);
}

function bandHeight(bounds: PixelRect, strideWidth = bounds.x1 - bounds.x0, pixels = BandPixels) {
  return Math.min(bounds.y1 - bounds.y0, Math.max(1, Math.floor(pixels / strideWidth)));
}

function readRows(surface: Surface, offset: number, info: ImageInfo, pixels: TypedArray) {
  const row = info.width * 4;
  if (info.width === surface.width) {
    pixels.set(surface.data.subarray(offset, offset + row * info.height));
    return;
  }
  for (let i = 0; i < info.height; i++, offset += surface.width * 4) {
    pixels.set(surface.data.subarray(offset, offset + row), i * row);
  }
}

// Render one row with Skia, then double the filled area on each copy.
function drawRepeatedRow(target: Surface, draw: (canvas: Canvas) => void) {
  if (!target.width || !target.height) {
    return;
  }
  drawBands(target, { x0: 0, y0: 0, x1: target.width, y1: 1 }, draw);
  for (let length = target.width * 4; length < target.data.length; length *= 2) {
    target.data.copyWithin(length, 0, length);
  }
}

function drawBands(
  target: Surface,
  bounds: PixelRect,
  draw: (canvas: Canvas, y: number, info: ImageInfo, memory: MallocObj, strided: boolean) => void,
  repeatColumn = false,
  strided = false,
  bandPixels = BandPixels,
) {
  const width = repeatColumn ? 1 : bounds.x1 - bounds.x0;
  if (bounds.x1 <= bounds.x0) {
    return;
  }
  const strideWidth = strided ? target.width : width;
  const rows = bandHeight(bounds, strided ? target.width : bounds.x1 - bounds.x0, bandPixels);
  if (!width || !rows) {
    return;
  }
  const ck = getSkia();
  const neededFloats = strided ? ((rows - 1) * target.width + width) * 4 : width * rows * 4;
  let memory: MallocObj;
  let temporary = false;
  if (neededFloats <= MaxScratchFloats) {
    const cached = BandScratchMemory.get(ck);
    if (cached && cached.floats >= neededFloats) {
      memory = cached.ptr;
    } else {
      if (cached) {
        BandScratchMemory.delete(ck);
        ck.Free(cached.ptr);
      }
      memory = ck.Malloc(Float32Array, neededFloats);
      BandScratchMemory.set(ck, { ptr: memory, floats: neededFloats });
    }
  } else {
    memory = ck.Malloc(Float32Array, neededFloats);
    temporary = true;
  }
  const rowBytes = strideWidth * BytesPerPixel;
  try {
    for (let y = bounds.y0; y < bounds.y1; y += rows) {
      const info = {
        width,
        height: Math.min(rows, bounds.y1 - y),
        colorType: ck.ColorType.RGBA_F32,
        alphaType: ck.AlphaType.Premul,
        colorSpace: ck.ColorSpace.SRGB,
      };
      const surface = ck.MakeRasterDirectSurface(info, memory, rowBytes);
      if (!surface) {
        throw new Error('Could not create the Skia float surface.');
      }
      try {
        draw(surface.getCanvas(), y, info, memory, strided);
        // Drawing can grow the WASM heap and detach earlier views.
        const pixels = memory.toTypedArray();
        let offset = (y * target.width + bounds.x0) * 4;
        const row = width * 4;
        if (repeatColumn) {
          // Keep the same band origins as a full-width gradient for exact rounding.
          const stride = target.width * 4;
          for (let i = 0; i < info.height; i++, offset += stride) {
            target.data.set(pixels.subarray(i * 4, i * 4 + 4), offset);
            for (let size = 4; size < stride; size *= 2) {
              target.data.copyWithin(offset + size, offset, offset + Math.min(size, stride - size));
            }
          }
        } else if (strided) {
          const spanFloats = ((info.height - 1) * target.width + width) * 4;
          target.data.set(pixels.subarray(0, spanFloats), offset);
        } else if (width === target.width) {
          target.data.set(pixels.subarray(0, row * info.height), offset);
        } else {
          for (let i = 0; i < info.height; i++, offset += target.width * 4) {
            target.data.set(pixels.subarray(i * row, (i + 1) * row), offset);
          }
        }
      } finally {
        surface.delete();
      }
    }
  } finally {
    if (temporary) {
      ck.Free(memory);
    }
  }
}
