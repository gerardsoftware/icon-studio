import type { CanvasKit, ImageFilter } from '@open-pencil/canvaskit';
import { length, numbers } from './svg-drawing.ts';
import type { Attributes, Drawing, Keep } from './svg-drawing.ts';

// Each row holds one independent channel. An alpha-only texture keeps Skia from
// premultiplying the RGB transfer curves by the alpha transfer curve.
const Transfer = `
  uniform shader image;
  uniform shader curves;
  half4 main(float2 p) {
    float4 c = image.eval(p);
    if (c.a > 0) c.rgb /= c.a;
    float4 index = saturate(c) * 255.0 + 0.5;
    half4 result = half4(
      curves.eval(float2(index.r, 0.5)).a,
      curves.eval(float2(index.g, 1.5)).a,
      curves.eval(float2(index.b, 2.5)).a,
      curves.eval(float2(index.a, 3.5)).a
    );
    return half4(result.rgb * result.a, result.a);
  }`;

const Channels = ['feFuncR', 'feFuncG', 'feFuncB', 'feFuncA'];

function transferFunction(attrs: Attributes) {
  switch (attrs.type ?? 'identity') {
    case 'identity':
      return undefined;
    case 'linear': {
      const slope = length(attrs.slope, 1, 1);
      const intercept = length(attrs.intercept);
      return (x: number) => slope * x + intercept;
    }
    case 'gamma': {
      const amplitude = length(attrs.amplitude, 1, 1);
      const exponent = length(attrs.exponent, 1, 1);
      const offset = length(attrs.offset);
      return (x: number) => amplitude * x ** exponent + offset;
    }
    case 'table':
    case 'discrete': {
      const entries = numbers(attrs.tableValues);
      if (!entries.length) {
        return undefined;
      }
      if (attrs.type === 'discrete') {
        return (x: number) => entries[Math.min(Math.floor(x * entries.length), entries.length - 1)] ?? x;
      }
      return (x: number) => {
        const position = x * (entries.length - 1);
        const index = Math.floor(position);
        const start = entries[index] ?? x;
        const end = entries[index + 1] ?? start;
        return start + (end - start) * (position - index);
      };
    }
    default:
      throw new Error(`Unsupported SVG transfer type: ${attrs.type}`);
  }
}

function toLinear(x: number) {
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}

function toSrgb(x: number) {
  return x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
}

export function componentTransfer(
  ck: CanvasKit,
  keep: Keep,
  source: ImageFilter | null,
  children: ReadonlyArray<Drawing>,
  linearRGB: boolean,
) {
  const functions = new Map(children.map(({ name, attrs }) => [name, attrs]));
  const transfers = Channels.map((name) => transferFunction(functions.get(name) ?? {}));
  if (!transfers.some(Boolean)) {
    return source;
  }
  const data = new Uint8Array(256 * Channels.length);
  for (const [channel, name] of Channels.entries()) {
    const apply = transfers[channel];
    const linear = linearRGB && name !== 'feFuncA';
    for (let i = 0; i < 256; i++) {
      if (!apply) {
        data[channel * 256 + i] = i;
        continue;
      }
      const x = i / 255;
      const y = apply(linear ? toLinear(x) : x);
      const result = linear ? toSrgb(y) : y;
      data[channel * 256 + i] = Math.round(255 * Math.min(1, Math.max(0, result)));
    }
  }
  const image = ck.MakeImage(
    {
      width: 256,
      height: Channels.length,
      colorType: ck.ColorType.Alpha_8,
      alphaType: ck.AlphaType.Premul,
      colorSpace: ck.ColorSpace.SRGB,
    },
    data,
    256,
  );
  if (!image) {
    throw new Error('Cannot create SVG component transfer table');
  }
  const curves = keep(
    keep(image).makeShaderOptions(ck.TileMode.Clamp, ck.TileMode.Clamp, ck.FilterMode.Nearest, ck.MipmapMode.None),
  );
  const effect = ck.RuntimeEffect.Make(Transfer);
  if (!effect) {
    throw new Error('Cannot compile SVG component transfer');
  }
  const filter = ck.ImageFilter.MakeRuntimeShaderWithInputs(keep(effect), [], { image: source }, 0, { curves });
  if (!filter) {
    throw new Error('Cannot bind SVG component transfer');
  }
  return keep(filter);
}
