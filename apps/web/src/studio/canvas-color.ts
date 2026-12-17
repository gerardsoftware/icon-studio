type Bounds = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

function contains(bounds: Bounds, x: number, y: number) {
  return x >= bounds.left && y >= bounds.top && x < bounds.left + bounds.width && y < bounds.top + bounds.height;
}

/** Map the visible part of a panned, zoomed artboard to its full-resolution preview. */
export function canvasPixel(
  artboard: Bounds,
  viewport: Bounds,
  resolution: Pick<HTMLCanvasElement, 'width' | 'height'>,
  x: number,
  y: number,
) {
  if (!contains(viewport, x, y) || !contains(artboard, x, y)) {
    return null;
  }
  return {
    x: Math.floor(((x - artboard.left) / artboard.width) * resolution.width),
    y: Math.floor(((y - artboard.top) / artboard.height) * resolution.height),
  };
}

// An odd side length gives the magnifier exactly one center pixel.
export const LensPixels = 15;

export function centerColor(image: Pick<ImageData, 'width' | 'height' | 'data'>) {
  const center = 4 * (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2));
  if (!image.data[center + 3]) {
    return null;
  }
  return (
    '#' +
    Array.from(image.data.subarray(center, center + 3), (channel) => channel.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/** Read the lens and its selected color together, excluding handles, guides and the backdrop. */
export function sampleCanvas(canvas: HTMLCanvasElement, x: number, y: number) {
  const viewport = canvas.closest('[data-preview-clip]') ?? canvas.closest('[role="application"]');
  if (!viewport) {
    return null;
  }
  const bounds = canvas.getBoundingClientRect();
  const pixel = canvasPixel(bounds, viewport.getBoundingClientRect(), canvas, x, y);
  if (!pixel) {
    return null;
  }
  // getImageData pads the area beyond the edges with transparent black.
  const radius = Math.floor(LensPixels / 2);
  const image = canvas.getContext('2d')?.getImageData(pixel.x - radius, pixel.y - radius, LensPixels, LensPixels);
  if (!image) {
    return null;
  }
  // Start keyboard movement at pixel centers so fractional zoom never skips a row at a boundary.
  const stepX = bounds.width / canvas.width;
  const stepY = bounds.height / canvas.height;
  return {
    image,
    hex: centerColor(image),
    stepX,
    stepY,
    centerX: bounds.left + (pixel.x + 0.5) * stepX,
    centerY: bounds.top + (pixel.y + 0.5) * stepY,
  };
}
