import { readSvgSize } from './svg.ts';

export interface ImageSize {
  readonly width: number;
  readonly height: number;
}

const PngSignature = 0x89_50_4e_47;
const IhdrType = 0x49_48_44_52;
const MinimumPngLength = 24;

/** Reads the pixel size and type from a PNG or JPEG header, or `undefined` for anything else. */
export function readRasterSize(bytes: Uint8Array): (ImageSize & { readonly mimeType: string }) | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isPng =
    bytes.length >= MinimumPngLength && view.getUint32(0) === PngSignature && view.getUint32(12) === IhdrType;
  if (isPng) {
    return { mimeType: 'image/png', width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return undefined;
  }
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      return undefined;
    }
    const marker = bytes[offset + 1] ?? 0;
    const length = view.getUint16(offset + 2);
    // Start-of-frame markers carry the size; C4, C8 and CC share the range but are tables and extensions.
    const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      return { mimeType: 'image/jpeg', width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    }
    offset += 2 + length;
  }
  return undefined;
}

/** The natural size of an SVG, PNG or JPEG image, or 0 × 0 when it cannot be read. */
export function readImageSize(bytes: Uint8Array, mimeType: string): ImageSize {
  if (mimeType === 'image/svg+xml') {
    return readSvgSize(new TextDecoder().decode(bytes));
  }
  const raster = readRasterSize(bytes);
  return raster ? { width: raster.width, height: raster.height } : { width: 0, height: 0 };
}
