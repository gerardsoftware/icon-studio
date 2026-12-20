import { SkiaRenderer } from '@open-pencil/core/canvas';

import { decodeDataUrl } from '#recipe/encoding';
import { readSvgElements, readSvgSize } from '#recipe/svg';
import { canImportVector } from '#renderer/open-pencil';
import { createSVGNodesFromImport, prepareSVGImport, SceneGraph } from '#renderer/open-pencil-engine';
import type { PixelBuffer } from '#renderer/pixel-buffer';
import { loadSkia } from '#renderer/skia';
import { makeRenderSurface } from '#renderer/skia-surface';

/** Paint the prepared artwork directly at its final resolution, including any overflow padding. */
export async function rasterizeArtwork(
  svg: string,
  width: number,
  height: number,
  backend: 'software' | 'auto' = 'software',
): Promise<PixelBuffer> {
  // Custom rasterizer callers can supply a pixel-sized root without a viewBox.
  if (!svg.includes('viewBox')) {
    const size = readSvgSize(svg);
    svg = svg.replace(/<svg\b/, `<svg viewBox="0 0 ${size.width || width} ${size.height || height}"`);
  }
  const placement = readPlacement(svg);
  const source = placement ? new TextDecoder().decode(decodeDataUrl(placement.href)) : svg;
  const target = placement ?? { width, height };
  const scene = importScene(source, target.width, target.height);
  if (!scene) {
    // Keep the wrapper so raster images, masks and nested SVGs draw at output resolution.
    const { rasterizeComplexSvg } = await import('./complex-svg.ts');
    return rasterizeComplexSvg(svg, width, height);
  }

  const ck = await loadSkia();
  // On small icons, GPU readback costs more than painting the paths in software.
  const surface =
    backend === 'auto' && width * height >= 256 * 256
      ? makeRenderSurface(ck, width, height)
      : ck.MakeSurface(width, height);
  if (!surface) {
    throw new Error(`Could not allocate a ${width} × ${height} artwork surface.`);
  }
  const renderer = new SkiaRenderer(ck, surface);
  try {
    const canvas = surface.getCanvas();
    canvas.clear(ck.TRANSPARENT);
    if (placement) {
      const { rotation, x, y } = placement;
      canvas.scale(width / placement.boxWidth, height / placement.boxHeight);
      if (rotation) {
        canvas.rotate(rotation.angle, rotation.cx, rotation.cy);
      }
      canvas.translate(x, y);
    }
    // The imported frame clips to its viewport. A prepared vector already includes its stroke padding.
    canvas.scale(target.width / scene.width, target.height / scene.height);
    renderer.renderSceneToCanvas(canvas, scene.graph, scene.pageId);
    surface.flush();
    const bytes = canvas.readPixels(0, 0, {
      width,
      height,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    });
    if (!bytes || bytes.byteLength !== width * height * 4) {
      throw new Error('Could not read artwork pixels.');
    }
    return { width, height, data: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength) };
  } finally {
    renderer.destroy();
  }
}

function importScene(svg: string, width: number, height: number) {
  if (!canImportVector(svg)) {
    return;
  }
  const data = prepareSVGImport(svg, { fit: { width, height } });
  if (!data?.sized) {
    return;
  }
  const graph = new SceneGraph();
  const page = graph.getPages()[0];
  if (!page || !createSVGNodesFromImport(graph, page.id, data, { transparentFrame: true, keepEmpty: true })) {
    return;
  }
  // The importer keeps solid color alpha separately. SkiaRenderer takes it from paint opacity.
  for (const node of graph.getAllNodes()) {
    for (const paint of [...node.fills, ...node.strokes]) {
      if (paint.type === 'SOLID' && paint.color.a !== 1) {
        paint.opacity *= paint.color.a;
      }
    }
  }
  return { graph, pageId: page.id, width: data.width, height: data.height };
}

const WrapperAttributes = new Set(['xmlns', 'width', 'height', 'viewBox']);
const ImageAttributes = new Set(['x', 'y', 'width', 'height', 'preserveAspectRatio', 'href', 'transform']);

// Only unwrap Icon Studio's single-image documents. Leave arbitrary SVG composition to the SVG renderer.
function readPlacement(svg: string) {
  if (!svg.includes('<image') || !svg.includes('data:image/svg+xml')) {
    return;
  }
  const elements = readSvgElements(svg);
  if (typeof elements === 'string' || elements.length !== 2 || elements[1]?.name !== 'image') {
    return;
  }
  const root = new Map(elements[0]?.attributes);
  const attrs = new Map(elements[1].attributes);
  if (
    [...root.keys()].some((key) => !WrapperAttributes.has(key)) ||
    [...attrs.keys()].some((key) => !ImageAttributes.has(key))
  ) {
    return;
  }
  const href = attrs.get('href');
  if (!href?.startsWith('data:image/svg+xml') || attrs.get('preserveAspectRatio') !== 'none') {
    return;
  }
  const transform = attrs.get('transform');
  const turn = transform?.match(/^rotate\(([^ ]+) ([^ ]+) ([^)]+)\)$/);
  if (transform && (!turn || !turn.slice(1).every((value) => Number.isFinite(Number(value))))) {
    return;
  }
  const x = Number(attrs.get('x') ?? 0);
  const y = Number(attrs.get('y') ?? 0);
  const width = Number(attrs.get('width'));
  const height = Number(attrs.get('height'));
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    return;
  }
  const { width: boxWidth, height: boxHeight } = readSvgSize(svg);
  if (root.get('viewBox') !== `0 0 ${boxWidth} ${boxHeight}`) {
    return;
  }
  return {
    boxWidth,
    boxHeight,
    href,
    x,
    y,
    width,
    height,
    rotation: turn && { angle: Number(turn[1]), cx: Number(turn[2]), cy: Number(turn[3]) },
  };
}
