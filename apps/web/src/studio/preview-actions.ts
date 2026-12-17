import type { PlatformImage } from '#engine/protocol';

/** ICO and ICNS cards expose one embedded PNG at a time. Android reuses names across densities. */
export function renderFilename({ path, size, detail }: PlatformImage) {
  const name = path.split('/').at(-1) ?? path;
  if (/\.(ico|icns)$/.test(name) || path.startsWith('android/res/')) {
    const scale = detail ? '@' + detail.replace('×', 'x') : '';
    return name.replace(/\.[^.]+$/, `-${size}${scale}.png`);
  }
  return name;
}

function vectorPng(element: HTMLImageElement, size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Cannot copy this vector as an image.');
  }
  context.drawImage(element, 0, 0, size, size);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('Could not encode the preview.'));
      }
    }, 'image/png');
  });
}

export async function copyRender({ image, size }: PlatformImage, element: HTMLImageElement) {
  const vector = image.type === 'image/svg+xml';
  if (vector && (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined')) {
    await navigator.clipboard.writeText(await image.text());
    return;
  }
  // Pass the promise directly so the clipboard write stays inside the click gesture.
  const item = vector
    ? new ClipboardItem({
        'image/png': vectorPng(element, size),
        'text/plain': image.slice(0, image.size, 'text/plain'),
        ...(ClipboardItem.supports?.('image/svg+xml') && { 'image/svg+xml': image }),
      })
    : new ClipboardItem({ 'image/png': image });
  await navigator.clipboard.write([item]);
}
