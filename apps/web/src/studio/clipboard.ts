import { readImageSize, validateSvg } from '@icon-studio/core/browser';
import { Effect } from 'effect';

import { readUpload } from '#studio/files';
import { isImagePath } from '#studio/state';
import type { ImportedFile } from '#studio/state';

const SvgMime = 'image/svg+xml';
const ImageExtensions = new Map([
  [SvgMime, 'svg'],
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
]);

function svgMarkup(text: string, html: string) {
  if (/^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg\b/i.test(text)) {
    return text.trim();
  }
  // Some editors supply only a fragment of HTML. Never insert clipboard markup into the page.
  return html.match(/<svg\b[\s\S]*<\/svg\s*>/i)?.[0];
}

function imageFile(blob: Blob) {
  const extension = ImageExtensions.get(blob.type);
  if (!extension) {
    return;
  }
  const name = extension === 'svg' ? 'pasted-vector.svg' : `pasted-image.${extension}`;
  return new File([blob], name, { type: blob.type });
}

/** Read event data before the browser clears it. Leave ordinary text pastes to the browser. */
export function readPaste(data: Pick<DataTransfer, 'files' | 'types' | 'getData'>) {
  const images = [...data.files].flatMap((file) => {
    if (isImagePath(file.name)) {
      return [file];
    }
    const named = imageFile(file);
    return named ? [named] : [];
  });
  if (images.length > 1 || images[0]?.type === SvgMime) {
    return readPastedImages(images);
  }
  const svg = svgMarkup(data.getData(SvgMime) || data.getData('text/plain'), data.getData('text/html'));
  if (svg) {
    return readPastedImages([svgFile(svg)]);
  }
  // Chromium advertises SVG but sometimes exposes only the PNG preview through getData().
  if (data.types.includes(SvgMime)) {
    return readClipboardImages(images);
  }
  return images.length ? readPastedImages(images) : undefined;
}

function svgFile(svg: string) {
  return new File([svg], 'pasted-vector.svg', { type: SvgMime });
}

export async function readClipboardImages(fallback?: ReadonlyArray<File>): Promise<ReadonlyArray<ImportedFile>> {
  let files: ReadonlyArray<File>;
  try {
    const items = await navigator.clipboard.read();
    files = (await Promise.all(items.map(readItem))).flat();
  } catch {
    if (fallback?.length) {
      return readPastedImages(fallback);
    }
    throw new Error(
      fallback
        ? 'Allow clipboard access to paste this SVG, or copy the SVG markup as text.'
        : 'Clipboard access is unavailable. Use Ctrl+V or ⌘V on the canvas to paste instead.',
    );
  }
  if (!files.length) {
    throw new Error('Copy an SVG, PNG or JPEG before pasting.');
  }
  return readPastedImages(files);
}

async function readItem(item: ClipboardItem) {
  for (const type of [SvgMime, 'text/plain', 'text/html', 'image/png', 'image/jpeg']) {
    if (!item.types.includes(type)) {
      continue;
    }
    const blob = await item.getType(type);
    const file = imageFile(blob);
    if (file) {
      return [file];
    }
    const text = await blob.text();
    const svg = type === 'text/html' ? svgMarkup('', text) : svgMarkup(text, '');
    if (svg) {
      return [svgFile(svg)];
    }
  }
  return [];
}

/** Validate the whole paste before changing the document or loading any SVG into the canvas. */
async function readPastedImages(files: ReadonlyArray<File>): Promise<ReadonlyArray<ImportedFile>> {
  return Promise.all(
    files.map(async (file) => {
      const image = await readUpload(file, file.name);
      if (typeof image.content === 'string') {
        await Effect.runPromise(validateSvg(image.content, image.path));
      } else if (!readImageSize(image.content, file.type).width) {
        throw new Error(`Cannot read ${image.path}. Paste a PNG, JPEG or SVG image.`);
      }
      return image;
    }),
  );
}
