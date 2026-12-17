import { encodeBase64 } from '@icon-studio/core/browser';

import { buildImportAction } from '#studio/import';
import { exportRecipeDocument } from '#studio/state';
import type { StudioState } from '#studio/state';

// Keep links short enough to paste into messaging apps. Large projects can still travel as icon.json.
const MaxLinkLength = 8000;
const MaxRecipeBytes = 1024 * 1024;
export const SharePrefix = 'share=';

export async function shareSnapshot(state: Pick<StudioState, 'config' | 'files'>, origin: string) {
  const recipe = exportRecipeDocument(state, 'wrapper');
  const json = JSON.stringify(recipe, null, 2) + '\n';
  const raw = new Blob([JSON.stringify(recipe)]);
  if (raw.size > MaxRecipeBytes || typeof CompressionStream === 'undefined') {
    return { json };
  }
  const stream = raw.stream().pipeThrough(new CompressionStream('gzip'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  const payload = encodeBase64(compressed).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const url = origin + '/#' + SharePrefix + payload;
  return { json, url: url.length <= MaxLinkLength ? url : undefined };
}

export async function openSnapshot(hash: string) {
  const payload = hash.slice(SharePrefix.length);
  if (!hash.startsWith(SharePrefix) || hash.length > MaxLinkLength || !/^[\w-]+$/.test(payload)) {
    throw new Error('Invalid project link.');
  }
  const bytes = Uint8Array.from(atob(payload.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  // Bound the expanded data before parsing any untrusted recipe, even for a tiny fragment.
  let size = 0;
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.length;
          if (size > MaxRecipeBytes) {
            throw new Error('Shared project exceeds the size limit.');
          }
          controller.enqueue(chunk);
        },
      }),
    );
  const content = await new Response(stream).text();
  return buildImportAction([{ path: 'icon.json', content }]);
}
