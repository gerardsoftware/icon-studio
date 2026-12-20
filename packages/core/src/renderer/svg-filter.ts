import type { Canvas, CanvasKit, ImageFilter, RuntimeEffect } from '@open-pencil/canvaskit';
import { color, currentColor, length, numbers } from './svg-drawing.ts';
import type { Attributes, Box, Drawing, Keep, Size } from './svg-drawing.ts';
import { linearBlend } from './svg-blend.ts';
import { componentTransfer } from './svg-transfer.ts';

const Crop = `
  uniform shader image;
  uniform float4 bounds;
  half4 main(float2 p) {
    if (any(lessThan(p, bounds.xy)) || any(greaterThanEqual(p, bounds.zw))) return half4(0);
    return image.eval(p);
  }`;

interface FilterResult {
  image: ImageFilter | null;
  region: Box;
}

function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function primitiveRegion(a: Attributes, defaults: Box, size: Size, relative?: Box): Box {
  if (a.x === undefined && a.y === undefined && a.width === undefined && a.height === undefined) {
    return defaults;
  }
  const sx = relative?.width ?? 1;
  const sy = relative?.height ?? 1;
  const w = relative ? 1 : size.width;
  const h = relative ? 1 : size.height;
  return {
    x: a.x === undefined ? defaults.x : (relative?.x ?? 0) + length(a.x, w) * sx,
    y: a.y === undefined ? defaults.y : (relative?.y ?? 0) + length(a.y, h) * sy,
    width: a.width === undefined ? defaults.width : length(a.width, w) * sx,
    height: a.height === undefined ? defaults.height : length(a.height, h) * sy,
  };
}

// Arithmetic operates on premultiplied channels. Only the color-space
// conversions use straight RGB, so alpha never passes through a gamma curve.
const Arithmetic = `
  uniform shader first;
  uniform shader second;
  uniform float4 k;
  uniform float linearRGB;
  float4 workingColor(float4 c) {
    if (linearRGB > 0 && c.a > 0) c.rgb = toLinearSrgb(saturate(c.rgb / c.a)) * c.a;
    return c;
  }
  half4 main(float2 p) {
    float4 a = workingColor(first.eval(p)), b = workingColor(second.eval(p));
    float4 v = saturate(k.x*a*b + k.y*a + k.z*b + k.w);
    v.rgb = min(v.rgb, v.aaa);
    if (linearRGB > 0 && v.a > 0) v.rgb = fromLinearSrgb(v.rgb / v.a) * v.a;
    return half4(v);
  }`;

export function svgBlendMode(ck: CanvasKit, blend = 'normal') {
  const mode = new Map([
    ['normal', ck.BlendMode.SrcOver],
    ['multiply', ck.BlendMode.Multiply],
    ['screen', ck.BlendMode.Screen],
    ['overlay', ck.BlendMode.Overlay],
    ['darken', ck.BlendMode.Darken],
    ['lighten', ck.BlendMode.Lighten],
    ['color-dodge', ck.BlendMode.ColorDodge],
    ['color-burn', ck.BlendMode.ColorBurn],
    ['exclusion', ck.BlendMode.Exclusion],
    ['hue', ck.BlendMode.Hue],
    ['saturation', ck.BlendMode.Saturation],
    ['color', ck.BlendMode.Color],
    ['luminosity', ck.BlendMode.Luminosity],
    ['plus-lighter', ck.BlendMode.Plus],
    ['difference', ck.BlendMode.Difference],
    ['soft-light', ck.BlendMode.SoftLight],
    ['hard-light', ck.BlendMode.HardLight],
  ]).get(blend);
  if (!mode) {
    throw new Error(`Unsupported SVG blend mode: ${blend}`);
  }
  return mode;
}

// Filter Effects §9.6. Saturation and hue rotation share the same luminance
// and diagonal terms. Only hue rotation adds the sine terms.
function colorMatrix(type = 'matrix', values?: string) {
  if (type === 'luminanceToAlpha') {
    return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.2126, 0.7152, 0.0722, 0, 0];
  }
  const entries = numbers(values);
  if (type === 'matrix') {
    return entries.length === 20 ? entries : undefined;
  }
  if (type !== 'saturate' && type !== 'hueRotate') {
    throw new Error(`Unsupported SVG color matrix type: ${type}`);
  }
  const [value] = entries;
  // Missing values default to identity. Wrong arity also passes the input through.
  if (entries.length !== 1 || value === undefined) {
    return undefined;
  }
  const angle = ((value % 360) * Math.PI) / 180;
  const c = type === 'saturate' ? value : Math.cos(angle);
  const s = type === 'saturate' ? 0 : Math.sin(angle);
  const r = 0.213 * (1 - c);
  const g = 0.715 * (1 - c);
  const b = 0.072 * (1 - c);
  // prettier-ignore
  return [
    r + c - 0.213 * s, g - 0.715 * s,      b + 0.928 * s,     0, 0,
    r + 0.143 * s,     g + c + 0.14 * s,   b - 0.283 * s,     0, 0,
    r - 0.787 * s,     g + 0.715 * s,      b + c + 0.072 * s, 0, 0,
    0,                 0,                  0,                 1, 0,
  ];
}

function usesLinearRGB(node: Drawing): boolean {
  const space = node.attrs['color-interpolation-filters'];
  if (space === 'sRGB' || space === 'linearRGB') {
    return space === 'linearRGB';
  }
  return node.parent ? usesLinearRGB(node.parent) : true;
}

/** SVG's omitted input is the previous result. Skia uses null for the original layer. */
export function createFilter(
  ck: CanvasKit,
  filter: Drawing,
  keep: Keep,
  viewport: Size,
  size: Size,
  region: Box,
  bounds: Box,
  drawFilterImage: (canvas: Canvas, href: string, frame: Size, aspect?: string) => void,
) {
  const relative = filter.attrs.primitiveUnits === 'objectBoundingBox' ? bounds : undefined;
  let previous: FilterResult = { image: null, region };
  const results = new Map<string, FilterResult>([['SourceGraphic', previous]]);
  const factory = ck.ImageFilter;
  let referenced: Box | undefined;
  function input(name?: string): ImageFilter | null {
    let result = name ? results.get(name) : previous;
    if (!result && name === 'SourceAlpha') {
      const alpha = keep(factory.MakeColorFilter(keep(ck.ColorFilter.MakeBlend(ck.BLACK, ck.BlendMode.SrcIn)), null));
      result = { image: alpha, region };
      results.set(name, result);
    }
    if (!result) {
      throw new Error(`Unsupported SVG filter input: ${name}`);
    }
    // Omitted subregion attributes inherit the union of the referenced inputs.
    if (referenced !== result.region) {
      referenced = referenced ? union(referenced, result.region) : result.region;
    }
    return result.image;
  }

  let cropEffect: RuntimeEffect | undefined;
  function crop(image: ImageFilter | null, box: Box) {
    if (!cropEffect) {
      const effect = ck.RuntimeEffect.Make(Crop);
      if (!effect) {
        throw new Error('Cannot compile SVG filter crop');
      }
      cropEffect = keep(effect);
    }
    // saveLayer already scales the filter's coordinates for objectBoundingBox.
    const sx = relative?.width ?? 1;
    const sy = relative?.height ?? 1;
    const rect = [
      Math.max(region.x, box.x) / sx,
      Math.max(region.y, box.y) / sy,
      Math.min(region.x + region.width, box.x + box.width) / sx,
      Math.min(region.y + region.height, box.y + box.height) / sy,
    ];
    const cropped = factory.MakeRuntimeShaderWithInputs(cropEffect, rect, { image }, 0);
    if (!cropped) {
      throw new Error('Cannot clip SVG filter result');
    }
    return keep(cropped);
  }

  function toLinearRGB(image: ImageFilter | null) {
    return keep(factory.MakeColorFilter(keep(ck.ColorFilter.MakeSRGBToLinearGamma()), image));
  }

  function toSRGB(image: ImageFilter) {
    return keep(factory.MakeColorFilter(keep(ck.ColorFilter.MakeLinearToSRGBGamma()), image));
  }

  function primitive(node: Drawing): ImageFilter | null {
    const { name, attrs: a, children } = node;
    const generator = name === 'feImage' || name === 'feFlood' || name === 'feTurbulence';
    const source = generator || name === 'feMerge' ? null : input(a.in);
    switch (name) {
      case 'feTurbulence': {
        const [x = 0, y = x] = numbers(a.baseFrequency);
        if (x < 0 || y < 0) {
          throw new Error('SVG turbulence frequencies must be nonnegative');
        }
        // Each octave halves the amplitude. Nine suffice for 8-bit channels.
        const octaves = Math.min(9, Math.max(0, Math.trunc(length(a.numOctaves, 1, 1))));
        const seed = Math.trunc(length(a.seed));
        const tile = a.stitchTiles === 'stitch' ? primitiveRegion(a, region, size, relative) : undefined;
        const width = tile ? Math.max(1, Math.round(tile.width / (relative?.width ?? 1))) : 0;
        const height = tile ? Math.max(1, Math.round(tile.height / (relative?.height ?? 1))) : 0;
        const shader =
          a.type === 'fractalNoise'
            ? ck.Shader.MakeFractalNoise(x, y, octaves, seed, width, height)
            : ck.Shader.MakeTurbulence(x, y, octaves, seed, width, height);
        const noise = keep(factory.MakeShader(keep(shader)));
        return usesLinearRGB(node) ? toSRGB(noise) : noise;
      }
      case 'feImage': {
        const href = (a.href ?? a['xlink:href'] ?? '').trim();
        // Local groups keep their original coordinate system. Embedded documents
        // and raster images fit the primitive's own viewport.
        const local = href.startsWith('#');
        const frame = local ? { x: 0, y: 0, ...size } : primitiveRegion(a, region, size, relative);
        if (frame.width <= 0 || frame.height <= 0) {
          return keep(factory.MakeShader(keep(ck.Shader.MakeColor(ck.TRANSPARENT, ck.ColorSpace.SRGB))));
        }
        const width = Math.ceil(viewport.width * Math.min(1, frame.width / size.width));
        const height = Math.ceil(viewport.height * Math.min(1, frame.height / size.height));
        const surface = ck.MakeSurface(width, height);
        if (!surface) {
          throw new Error('Cannot allocate SVG backdrop');
        }
        try {
          const canvas = surface.getCanvas();
          canvas.clear(ck.TRANSPARENT);
          canvas.scale(width / frame.width, height / frame.height);
          drawFilterImage(canvas, href, frame, a.preserveAspectRatio);
          const image = keep(surface.makeImageSnapshot());
          const sx = relative?.width ?? 1;
          const sy = relative?.height ?? 1;
          const result = factory.MakeImage(
            image,
            { filter: ck.FilterMode.Linear, mipmap: ck.MipmapMode.None },
            ck.XYWHRect(0, 0, width, height),
            ck.XYWHRect(frame.x / sx, frame.y / sy, frame.width / sx, frame.height / sy),
          );
          if (!result) {
            throw new Error('Cannot create SVG backdrop');
          }
          return keep(result);
        } finally {
          surface.dispose();
        }
      }
      case 'feDisplacementMap': {
        const channel = (key?: string) => {
          switch (key) {
            case 'R':
              return ck.ColorChannel.Red;
            case 'G':
              return ck.ColorChannel.Green;
            case 'B':
              return ck.ColorChannel.Blue;
            default:
              return ck.ColorChannel.Alpha;
          }
        };
        const x = channel(a.xChannelSelector);
        const y = channel(a.yChannelSelector);
        const map = input(a.in2);
        // Only the displacement channels use the filter color space, never the artwork.
        const rgb = x !== ck.ColorChannel.Alpha || y !== ck.ColorChannel.Alpha;
        const displacement = rgb && usesLinearRGB(node) ? toLinearRGB(map) : map;
        return keep(factory.MakeDisplacementMap(x, y, length(a.scale), displacement, source));
      }
      case 'feOffset':
        return keep(factory.MakeOffset(length(a.dx), length(a.dy), source));
      case 'feMorphology': {
        const [x = 0, y = x] = numbers(a.radius);
        if (x <= 0 || y <= 0) {
          return source;
        }
        return keep(a.operator === 'dilate' ? factory.MakeDilate(x, y, source) : factory.MakeErode(x, y, source));
      }
      case 'feGaussianBlur':
      case 'feDropShadow': {
        const [x = 0, y = x] = numbers(a.stdDeviation ?? (name === 'feDropShadow' ? '2' : '0'));
        if (name === 'feGaussianBlur') {
          if (x === 0 && y === 0) {
            return source;
          }
          const linear = a.in !== 'SourceAlpha' && usesLinearRGB(node);
          const image = linear ? toLinearRGB(source) : source;
          const mode = a.edgeMode === 'duplicate' ? ck.TileMode.Clamp : ck.TileMode.Decal;
          const blurred = keep(factory.MakeBlur(x, y, mode, image));
          return linear ? toSRGB(blurred) : blurred;
        }
        return keep(factory.MakeDropShadow(length(a.dx, 1, 2), length(a.dy, 1, 2), x, y, flood(), source));
      }
      case 'feFlood':
        return keep(factory.MakeShader(keep(ck.Shader.MakeColor(flood(), ck.ColorSpace.SRGB))));
      case 'feComponentTransfer':
        return componentTransfer(ck, keep, source, children, usesLinearRGB(node));
      case 'feColorMatrix': {
        const values = colorMatrix(a.type, a.values);
        if (!values) {
          return source;
        }
        const cf = ck.ColorFilter;
        let matrix = keep(cf.MakeMatrix(values));
        if (usesLinearRGB(node)) {
          matrix = keep(cf.MakeCompose(matrix, keep(cf.MakeSRGBToLinearGamma())));
          matrix = keep(cf.MakeCompose(keep(cf.MakeLinearToSRGBGamma()), matrix));
        }
        return keep(factory.MakeColorFilter(matrix, source));
      }
      case 'feBlend': {
        const background = input(a.in2);
        if (usesLinearRGB(node)) {
          return linearBlend(ck, keep, a.mode, background, source);
        }
        return keep(factory.MakeBlend(svgBlendMode(ck, a.mode), background, source));
      }
      case 'feComposite': {
        const background = input(a.in2);
        if (a.operator === 'arithmetic') {
          const effect = ck.RuntimeEffect.Make(Arithmetic);
          if (!effect) {
            throw new Error('Cannot compile SVG arithmetic composite');
          }
          const result = factory.MakeRuntimeShaderWithInputs(
            keep(effect),
            [length(a.k1), length(a.k2), length(a.k3), length(a.k4), Number(usesLinearRGB(node))],
            { first: source, second: background },
            0,
          );
          if (!result) {
            throw new Error('Cannot compose SVG filter inputs');
          }
          return keep(result);
        }
        const mode = new Map([
          ['over', ck.BlendMode.SrcOver],
          ['in', ck.BlendMode.SrcIn],
          ['out', ck.BlendMode.SrcOut],
          ['atop', ck.BlendMode.SrcATop],
          ['xor', ck.BlendMode.Xor],
        ]).get(a.operator ?? 'over');
        if (!mode) {
          throw new Error(`Unsupported SVG composite: ${a.operator}`);
        }
        return keep(factory.MakeBlend(mode, background, source));
      }
      case 'feMerge': {
        let merged: ImageFilter | null | undefined;
        for (const child of children) {
          if (child.name !== 'feMergeNode') {
            throw new Error(`Unsupported SVG merge element <${child.name}>`);
          }
          const layer = input(child.attrs.in);
          merged = merged === undefined ? layer : keep(factory.MakeBlend(ck.BlendMode.SrcOver, merged, layer));
        }
        return merged ?? null;
      }
      default:
        throw new Error(`Unsupported SVG filter <${name}>`);
    }
    function flood() {
      const value = a['flood-color']?.trim() ?? 'black';
      const paint = value.toLowerCase() === 'currentcolor' ? currentColor(node) : value;
      return color(ck, paint, length(a['flood-opacity'], 1, 1));
    }
  }
  for (const child of filter.children) {
    referenced = undefined;
    const image = primitive(child);
    const box = primitiveRegion(child.attrs, referenced ?? region, size, relative);
    // The canvas already clips the final result to the outer filter region.
    const outerClip = box === region && child === filter.children.at(-1);
    previous = { image: outerClip ? image : crop(image, box), region: box };
    if (child.attrs.result) {
      results.set(child.attrs.result, previous);
    }
  }
  return previous.image;
}
