import type { Canvas, CanvasKit, ImageFilter } from '@open-pencil/canvaskit';
import { color, length, numbers } from './svg-drawing.ts';
import type { Drawing, Keep, Size } from './svg-drawing.ts';

const Arithmetic = `
  uniform shader first;
  uniform shader second;
  uniform float4 k;
  half4 main(float2 p) {
    half4 a = first.eval(p), b = second.eval(p);
    half4 v = half4(clamp(k.x*a*b + k.y*a + k.z*b + k.w, 0.0, 1.0));
    return half4(min(v.rgb, v.aaa), v.a);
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
  drawReference: (canvas: Canvas, href: string) => void,
) {
  const results = new Map<string, ImageFilter | null>([['SourceGraphic', null]]);
  const factory = ck.ImageFilter;
  let previous: ImageFilter | null = null;
  function input(name?: string): ImageFilter | null {
    if (!name) {
      return previous;
    }
    const known = results.get(name);
    if (known !== undefined) {
      return known;
    }
    if (name === 'SourceAlpha') {
      const alpha = keep(factory.MakeColorFilter(keep(ck.ColorFilter.MakeBlend(ck.BLACK, ck.BlendMode.SrcIn)), null));
      results.set(name, alpha);
      return alpha;
    }
    throw new Error(`Unsupported SVG filter input: ${name}`);
  }

  function primitive(node: Drawing): ImageFilter | null {
    const { name, attrs: a, children } = node;
    const source = input(a.in);
    switch (name) {
      case 'feImage': {
        // The favicon lens samples a local group in the filter's coordinate system.
        const href = a.href ?? a['xlink:href'];
        if (!href?.startsWith('#')) {
          throw new Error('SVG filter images require local references');
        }
        const width = Math.ceil(viewport.width),
          height = Math.ceil(viewport.height);
        const surface = ck.MakeSurface(width, height);
        if (!surface) {
          throw new Error('Cannot allocate SVG backdrop');
        }
        try {
          const canvas = surface.getCanvas();
          canvas.clear(ck.TRANSPARENT);
          canvas.scale(width / size.width, height / size.height);
          drawReference(canvas, href);
          const image = keep(surface.makeImageSnapshot());
          const result = factory.MakeImage(
            image,
            { filter: ck.FilterMode.Linear, mipmap: ck.MipmapMode.None },
            ck.XYWHRect(0, 0, width, height),
            ck.XYWHRect(0, 0, size.width, size.height),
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
        return keep(
          factory.MakeDisplacementMap(
            channel(a.xChannelSelector),
            channel(a.yChannelSelector),
            length(a.scale),
            input(a.in2),
            source,
          ),
        );
      }
      case 'feOffset':
        return keep(factory.MakeOffset(length(a.dx), length(a.dy), source));
      case 'feGaussianBlur':
      case 'feDropShadow': {
        const [x = 0, y = x] = numbers(a.stdDeviation ?? (name === 'feDropShadow' ? '2' : '0'));
        if (name === 'feGaussianBlur') {
          return keep(
            factory.MakeBlur(x, y, a.edgeMode === 'duplicate' ? ck.TileMode.Clamp : ck.TileMode.Decal, source),
          );
        }
        return keep(factory.MakeDropShadow(length(a.dx, 1, 2), length(a.dy, 1, 2), x, y, flood(), source));
      }
      case 'feFlood':
        return keep(factory.MakeShader(keep(ck.Shader.MakeColor(flood(), ck.ColorSpace.SRGB))));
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
      case 'feBlend':
        return keep(factory.MakeBlend(svgBlendMode(ck, a.mode), input(a.in2), source));
      case 'feComposite': {
        const background = input(a.in2);
        if (a.operator === 'arithmetic') {
          const effect = ck.RuntimeEffect.Make(Arithmetic);
          if (!effect) {
            throw new Error('Cannot compile SVG arithmetic composite');
          }
          const result = factory.MakeRuntimeShaderWithInputs(
            keep(effect),
            [length(a.k1), length(a.k2), length(a.k3), length(a.k4)],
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
      return color(ck, a['flood-color'] ?? 'black', length(a['flood-opacity'], 1, 1));
    }
  }
  for (const child of filter.children) {
    previous = primitive(child);
    if (child.attrs.result) {
      results.set(child.attrs.result, previous);
    }
  }
  return previous;
}
