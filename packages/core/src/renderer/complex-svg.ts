import type { Canvas, CanvasKit, Path, Shader } from '@open-pencil/canvaskit';
import { decodeDataUrl } from '#recipe/encoding';
import { readSvgSize } from '#recipe/svg';
import type { PixelBuffer } from '#renderer/pixel-buffer';
import { loadSkia } from '#renderer/skia';
import { color, gradient, length, numbers, parseDrawing, resolvePaint, shape, transform } from './svg-drawing.ts';
import type { Attributes, Box, Drawing, Keep, ResolvedPaint, Size } from './svg-drawing.ts';
import { createFilter, svgBlendMode } from './svg-filter.ts';

const Definitions = new Set([
  'style',
  'defs',
  'clipPath',
  'filter',
  'mask',
  'symbol',
  'linearGradient',
  'radialGradient',
  'pattern',
  'marker',
]);
const Inherited = [
  'color',
  'fill',
  'fill-opacity',
  'fill-rule',
  'clip-rule',
  'visibility',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'paint-order',
];
const MaxDepth = 96;
const MaxInstances = 100_000;

export async function rasterizeComplexSvg(svg: string, width: number, height: number): Promise<PixelBuffer> {
  const ck = await loadSkia();
  const surface = ck.MakeSurface(width, height);
  if (!surface) {
    throw new Error('Cannot allocate SVG surface');
  }
  try {
    const canvas = surface.getCanvas();
    canvas.clear(ck.TRANSPARENT);
    drawDocument(ck, canvas, svg, { width, height }, { active: new Set(), instances: 0, output: { width, height } });
    surface.flush();
    const bytes = canvas.readPixels(0, 0, {
      width,
      height,
      colorSpace: ck.ColorSpace.SRGB,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
    });
    if (!bytes || bytes.BYTES_PER_ELEMENT !== 1) {
      throw new Error('Cannot read SVG pixels');
    }
    return { width, height, data: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
  } finally {
    surface.dispose();
  }
}

interface Traversal {
  active: Set<Drawing>;
  instances: number;
  output: Size;
}

// Paint servers and stencils inherit from their definition, independently of the referencing shape.
function ancestorStyle(node: Drawing) {
  const inherited: Attributes = {};
  for (let parent = node.parent; parent; parent = parent.parent) {
    for (const key of Inherited) {
      const value = parent.attrs[key];
      if (value !== undefined && value !== 'inherit') {
        inherited[key] ??= value;
      }
    }
  }
  return inherited;
}

function drawDocument(ck: CanvasKit, target: Canvas, svg: string, viewport: Size, walk: Traversal) {
  const { root, resolve } = parseDrawing(svg);
  draw(target, root, viewport, {});

  // Record one vector tile. Skia scales and repeats it at the final paint resolution.
  function pattern({ attrs: a, content }: ResolvedPaint, box: Box, size: Size, keep: Keep, device?: Array<number>) {
    const user = a.patternUnits === 'userSpaceOnUse';
    const x = user ? length(a.x, size.width) : box.x + length(a.x) * box.width;
    const y = user ? length(a.y, size.height) : box.y + length(a.y) * box.height;
    const width = user ? length(a.width, size.width) : length(a.width) * box.width;
    const height = user ? length(a.height, size.height) : length(a.height) * box.height;
    if (width <= 0 || height <= 0) {
      return;
    }
    const recorder = keep(new ck.PictureRecorder());
    const tile = ck.XYWHRect(0, 0, width, height);
    const canvas = recorder.beginRecording(tile);
    if (a.viewBox) {
      const [vx = 0, vy = 0, w = 0, h = 0] = numbers(a.viewBox);
      if (w <= 0 || h <= 0) {
        return;
      }
      fit(canvas, { width, height }, { x: vx, y: vy, width: w, height: h }, a.preserveAspectRatio);
      size = { width: w, height: h };
    } else if (a.patternContentUnits === 'objectBoundingBox') {
      canvas.scale(box.width, box.height);
      size = { width: 1, height: 1 };
    }
    draw(canvas, content, size, ancestorStyle(content), false, {});
    const picture = keep(recorder.finishRecordingAsPicture());
    const matrix = ck.Matrix.multiply(transform(ck, a.patternTransform), ck.Matrix.translated(x, y));
    const local = device ? ck.Matrix.multiply(device, matrix) : matrix;
    return picture.makeShader(ck.TileMode.Repeat, ck.TileMode.Repeat, ck.FilterMode.Linear, local, tile);
  }

  function draw(
    canvas: Canvas,
    node: Drawing,
    size: Size,
    parent: Attributes,
    clipping = false,
    instance?: Attributes,
    measure?: (path: Path) => void,
  ) {
    const { name, attrs: a } = node;
    if (a.display === 'none' || (!instance && Definitions.has(name))) {
      return;
    }
    if (walk.active.has(node)) {
      throw new Error('Circular SVG reference');
    }
    if (walk.active.size >= MaxDepth || ++walk.instances > MaxInstances) {
      throw new Error('SVG expansion limit exceeded');
    }
    walk.active.add(node);
    const count = canvas.getSaveCount();
    canvas.save();
    const owned: Array<{ delete(): void }> = [];
    const keep: Keep = (object) => {
      owned.push(object);
      return object;
    };
    try {
      const style = { ...parent };
      for (const key of Inherited) {
        if (a[key] !== undefined && a[key] !== 'inherit') {
          style[key] = a[key];
        }
      }
      if (a.transform) {
        canvas.concat(transform(ck, a.transform));
      }
      for (const key of ['marker', 'marker-start', 'marker-mid', 'marker-end', 'transform-origin', 'transform-box']) {
        if (a[key] && a[key] !== 'none') {
          throw new Error(`Unsupported SVG property: ${key}`);
        }
      }
      if (name === 'svg' || name === 'symbol') {
        const w = node === root ? viewport.width : length(instance?.width ?? a.width, size.width, size.width);
        const h = node === root ? viewport.height : length(instance?.height ?? a.height, size.height, size.height);
        if (w <= 0 || h <= 0) {
          return;
        }
        if (node !== root) {
          canvas.translate(length(a.x, size.width), length(a.y, size.height));
        }
        if (a.overflow !== 'visible') {
          canvas.clipRect(ck.XYWHRect(0, 0, w, h), ck.ClipOp.Intersect, true);
        }
        const [x = 0, y = 0, width = w, height = h] = numbers(a.viewBox);
        if (width <= 0 || height <= 0) {
          return;
        }
        fit(canvas, { width: w, height: h }, { x, y, width, height }, a.preserveAspectRatio);
        size = { width, height };
      }
      const isContainer = ['svg', 'symbol', 'g', 'a', 'mask', 'clipPath', 'pattern'].includes(name);
      const path = isContainer || name === 'image' || name === 'use' ? undefined : keep(shape(ck, node, size));
      let bounds = path ? pathBox(path) : { x: 0, y: 0, ...size };
      const clip = a['clip-path'] && a['clip-path'] !== 'none' ? resolve(a['clip-path'], 'clipPath') : undefined;
      const mask = a.mask && a.mask !== 'none' ? resolve(a.mask, 'mask') : undefined;
      const filter = a.filter && a.filter !== 'none' ? resolve(a.filter, 'filter') : undefined;
      const relative = filter?.attrs.primitiveUnits === 'objectBoundingBox';
      const deferFilter = !path && filter && (relative || filter.attrs.filterUnits !== 'userSpaceOnUse');
      const blend = a['mix-blend-mode'] ?? 'normal';
      if (mask || clip || a.opacity || blend !== 'normal' || a.isolation === 'isolate') {
        const paint = keep(new ck.Paint());
        paint.setAlphaf(length(a.opacity, 1, 1));
        paint.setBlendMode(svgBlendMode(ck, blend));
        canvas.saveLayer(paint);
      }
      const beforeFilter = canvas.getSaveCount();
      function beginFilter(definition: Drawing) {
        const paint = keep(new ck.Paint());
        const region = effectRegion(definition, size, bounds);
        paint.setImageFilter(
          createFilter(ck, definition, keep, walk.output, size, region, bounds, (backdrop, href, frame, aspect) => {
            if (href.startsWith('#')) {
              draw(backdrop, resolve(href), size, {});
            } else {
              const attrs = { href, width: '100%', height: '100%', preserveAspectRatio: aspect };
              drawImage(ck, backdrop, attrs, frame, walk, keep);
            }
          }),
        );
        canvas.save();
        clipRegion(ck, canvas, region);
        // Skia interprets distances in the matrix active at saveLayer. Keep the
        // source geometry in user space and scale only the filter primitives.
        if (relative) {
          canvas.scale(bounds.width, bounds.height);
        }
        canvas.saveLayer(paint);
        if (relative) {
          canvas.scale(1 / bounds.width, 1 / bounds.height);
        }
      }
      if (filter && !deferFilter) {
        if (relative && (!bounds.width || !bounds.height)) {
          return;
        }
        beginFilter(filter);
      }
      // Object-relative masks and filters need the combined geometry in this group's own coordinates.
      // Collect paths during traversal rather than expanding use references a second time.
      const needsBounds =
        deferFilter ||
        clip?.attrs.clipPathUnits === 'objectBoundingBox' ||
        (mask && (mask.attrs.maskContentUnits === 'objectBoundingBox' || mask.attrs.maskUnits !== 'userSpaceOnUse'));
      const inverse = !path && needsBounds ? ck.Matrix.invert(canvas.getTotalMatrix()) : null;
      const outline = inverse ? keep(new ck.PathBuilder()) : undefined;
      // Record filtered groups once so their bounds are known before saveLayer.
      const recorder = deferFilter && inverse ? keep(new ck.PictureRecorder()) : undefined;
      const source = recorder ? recorder.beginRecording(Array.from(canvas.getDeviceClipBounds())) : canvas;
      if (recorder) {
        source.concat(canvas.getTotalMatrix());
      }
      const collect =
        outline && inverse
          ? (part: Path) => {
              outline.addPath(part, ck.Matrix.multiply(inverse, source.getTotalMatrix()));
            }
          : measure;
      source.save();
      if (isContainer) {
        for (const child of node.children) {
          draw(source, child, size, style, clipping, undefined, collect);
        }
      } else if (name === 'use') {
        source.translate(length(a.x, size.width), length(a.y, size.height));
        draw(source, resolve(a.href ?? a['xlink:href']), size, style, clipping, a, collect);
      } else if (style.visibility !== 'hidden' && style.visibility !== 'collapse') {
        if (path) {
          measure?.(path);
          paintPath(
            ck,
            source,
            path,
            size,
            style,
            clipping,
            (value, device) => {
              const paint = resolvePaint(resolve, value);
              return paint.name === 'pattern'
                ? pattern(paint, bounds, size, keep, device)
                : gradient(ck, paint, bounds, size, device);
            },
            keep,
            a['vector-effect'],
          );
        } else {
          const rect = drawImage(ck, source, a, size, walk, keep);
          if (rect && collect) {
            collect(keep(new ck.PathBuilder().addRect(rect).detachAndDelete()));
          }
        }
      }
      source.restore();
      if (outline) {
        const geometry = keep(outline.detach());
        bounds = pathBox(geometry);
        measure?.(geometry);
        if (recorder && filter && inverse) {
          const picture = keep(recorder.finishRecordingAsPicture());
          if (!bounds.width || !bounds.height) {
            return;
          }
          beginFilter(filter);
          canvas.concat(inverse);
          canvas.drawPicture(picture);
        }
      }
      canvas.restoreToCount(beforeFilter);
      // Composite the whole mask once, so overlapping children share coverage.
      for (const stencil of [clip, mask]) {
        if (!stencil) {
          continue;
        }
        const paint = keep(new ck.Paint());
        paint.setBlendMode(ck.BlendMode.DstIn);
        if (stencil === mask && stencil.attrs['mask-type'] !== 'alpha') {
          paint.setColorFilter(keep(ck.ColorFilter.MakeLuma()));
        }
        canvas.saveLayer(paint);
        if (stencil === mask) {
          clipRegion(ck, canvas, effectRegion(stencil, size, bounds));
        }
        const normalized =
          (stencil === clip ? stencil.attrs.clipPathUnits : stencil.attrs.maskContentUnits) === 'objectBoundingBox';
        if (normalized) {
          canvas.translate(bounds.x, bounds.y);
          canvas.scale(bounds.width, bounds.height);
        }
        const stencilSize = normalized ? { width: 1, height: 1 } : size;
        draw(canvas, stencil, stencilSize, ancestorStyle(stencil), stencil === clip, {});
        canvas.restore();
      }
    } finally {
      canvas.restoreToCount(count);
      for (const object of owned.reverse()) {
        object.delete();
      }
      walk.active.delete(node);
    }
  }
}

function pathBox(path: Path) {
  const [x = 0, y = 0, right = 0, bottom = 0] = path.computeTightBounds();
  return { x, y, width: right - x, height: bottom - y };
}

function effectRegion(node: Drawing, size: Size, bounds: Box): Box {
  const a = node.attrs;
  const user = (node.name === 'mask' ? a.maskUnits : a.filterUnits) === 'userSpaceOnUse';
  const { x, y, width, height } = user ? { x: 0, y: 0, ...size } : bounds;
  const unitX = user ? 1 : width,
    unitY = user ? 1 : height;
  return {
    x: x + length(a.x ?? '-10%', user ? width : 1) * unitX,
    y: y + length(a.y ?? '-10%', user ? height : 1) * unitY,
    width: length(a.width ?? '120%', user ? width : 1) * unitX,
    height: length(a.height ?? '120%', user ? height : 1) * unitY,
  };
}

function clipRegion(ck: CanvasKit, canvas: Canvas, { x, y, width, height }: Box) {
  canvas.clipRect(ck.XYWHRect(x, y, width, height), ck.ClipOp.Intersect, true);
}

function fit(canvas: Canvas, viewport: Size, box: Box, aspect = 'xMidYMid meet') {
  let sx = viewport.width / box.width,
    sy = viewport.height / box.height;
  if (aspect !== 'none') {
    sx = sy = aspect.includes('slice') ? Math.max(sx, sy) : Math.min(sx, sy);
    const dx = viewport.width - box.width * sx,
      dy = viewport.height - box.height * sy;
    canvas.translate(
      aspect.includes('xMin') ? 0 : aspect.includes('xMax') ? dx : dx / 2,
      aspect.includes('YMin') ? 0 : aspect.includes('YMax') ? dy : dy / 2,
    );
  }
  canvas.scale(sx, sy);
  canvas.translate(-box.x, -box.y);
}

function drawImage(ck: CanvasKit, canvas: Canvas, a: Attributes, size: Size, walk: Traversal, keep: Keep) {
  const href = a.href ?? a['xlink:href'] ?? '';
  if (!/^data:image\//i.test(href)) {
    throw new Error('SVG images require image data URLs');
  }
  const bytes = decodeDataUrl(href);
  const svg = /^data:image\/svg\+xml[;,]/i.test(href) ? new TextDecoder().decode(bytes) : undefined;
  const image = svg === undefined ? ck.MakeImageFromEncoded(bytes) : null;
  if (image) {
    keep(image);
  }
  if (!image && svg === undefined) {
    throw new Error('Cannot decode embedded SVG image');
  }
  const natural = image ? { width: image.width(), height: image.height() } : readSvgSize(svg ?? '');
  if (!(natural.width > 0 && natural.height > 0)) {
    throw new Error('Embedded SVG requires dimensions or a viewBox');
  }
  const width = length(a.width, size.width, natural.width),
    height = length(a.height, size.height, natural.height);
  if (width <= 0 || height <= 0) {
    return;
  }
  const x = length(a.x, size.width),
    y = length(a.y, size.height);
  canvas.save();
  canvas.translate(x, y);
  canvas.clipRect(ck.XYWHRect(0, 0, width, height), ck.ClipOp.Intersect, true);
  fit(canvas, { width, height }, { x: 0, y: 0, ...natural }, a.preserveAspectRatio);
  if (image) {
    const rect = ck.XYWHRect(0, 0, natural.width, natural.height);
    canvas.drawImageRectOptions(image, rect, rect, ck.FilterMode.Linear, ck.MipmapMode.None, keep(new ck.Paint()));
  } else if (svg !== undefined) {
    // Pixel-sized embedded documents (including the doctor probe) may omit the viewBox.
    // Validate the normalized document independently of its embedding SVG.
    const source = svg.replace(/<svg\b[^>]*>/, (tag) =>
      /\sviewBox\s*=/.test(tag) ? tag : tag.replace('<svg', `<svg viewBox="0 0 ${natural.width} ${natural.height}"`),
    );
    drawDocument(ck, canvas, source, natural, walk);
  }
  canvas.restore();
  return ck.XYWHRect(x, y, width, height);
}

function paintPath(
  ck: CanvasKit,
  canvas: Canvas,
  path: Path,
  size: Size,
  a: Attributes,
  clipping: boolean,
  shader: (value: string, device?: Array<number>) => Shader | undefined,
  keep: Keep,
  vectorEffect?: string,
) {
  if (a[clipping ? 'clip-rule' : 'fill-rule'] === 'evenodd') {
    path.setFillType(ck.FillType.EvenOdd);
  }
  const order = a['paint-order']?.startsWith('stroke') ? ['stroke', 'fill'] : ['fill', 'stroke'];
  for (const type of order) {
    const stroke = type === 'stroke';
    const value = clipping ? (stroke ? 'none' : 'black') : (a[type] ?? (stroke ? 'none' : 'black'));
    if (value === 'none') {
      continue;
    }
    const paint = keep(new ck.Paint());
    paint.setAntiAlias(true);
    const device = stroke && vectorEffect === 'non-scaling-stroke' ? canvas.getTotalMatrix() : undefined;
    const opacity = clipping ? 1 : length(a[`${type}-opacity`], 1, 1);
    if (value.startsWith('url(')) {
      const fill = shader(value, device);
      if (!fill) {
        continue;
      }
      paint.setShader(keep(fill));
      paint.setAlphaf(opacity);
    } else {
      paint.setColor(color(ck, value === 'currentColor' ? (a.color ?? 'black') : value, opacity));
    }
    if (stroke) {
      const diagonal = Math.hypot(size.width, size.height) / Math.SQRT2;
      const width = length(a['stroke-width'], diagonal, 1);
      if (width <= 0) {
        continue;
      }
      paint.setStyle(ck.PaintStyle.Stroke);
      paint.setStrokeWidth(width);
      paint.setStrokeCap(
        a['stroke-linecap'] === 'round'
          ? ck.StrokeCap.Round
          : a['stroke-linecap'] === 'square'
            ? ck.StrokeCap.Square
            : ck.StrokeCap.Butt,
      );
      paint.setStrokeJoin(
        a['stroke-linejoin'] === 'round'
          ? ck.StrokeJoin.Round
          : a['stroke-linejoin'] === 'bevel'
            ? ck.StrokeJoin.Bevel
            : ck.StrokeJoin.Miter,
      );
      paint.setStrokeMiter(length(a['stroke-miterlimit'], 1, 4));
      const dash = a['stroke-dasharray'];
      if (dash && dash !== 'none') {
        const intervals = numbers(dash, diagonal);
        if (intervals.some((n) => n < 0)) {
          throw new Error('Invalid SVG dash length');
        }
        if (intervals.some((n) => n > 0)) {
          paint.setPathEffect(
            keep(
              ck.PathEffect.MakeDash(
                intervals.length % 2 ? [...intervals, ...intervals] : intervals,
                length(a['stroke-dashoffset'], diagonal),
              ),
            ),
          );
        }
      }
    }
    if (device) {
      // Measure width, dashes and phase along the transformed path. A single
      // scale factor cannot compensate for unequal X and Y scales or skew.
      const inverse = ck.Matrix.invert(device);
      if (!inverse) {
        continue;
      }
      const transformed = keep(new ck.PathBuilder(path).transform(device).detachAndDelete());
      canvas.save();
      canvas.concat(inverse);
      canvas.drawPath(transformed, paint);
      canvas.restore();
    } else {
      canvas.drawPath(path, paint);
    }
  }
}
