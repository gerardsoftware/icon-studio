import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vite-plus/test';
import { DefaultPreset, Presets } from '#presets/presets';
import { openSnapshot, shareSnapshot } from '#studio/share';
import { createStudioState, serializeRecipe, studioReducer } from '#studio/state';

const origin = 'https://studio.example';
const blank = createStudioState(DefaultPreset);

const fragment = (text: string) =>
  'share=' + Buffer.from(gzipSync(new TextEncoder().encode(text))).toString('base64url');

describe('shared project snapshots', () => {
  it.each(Presets)('opens $label with embedded files and unsaved edits using only the fragment', async (preset) => {
    const state = studioReducer(createStudioState(preset), { type: 'rename', name: '雨 ✦' });
    const { url, json } = await shareSnapshot(state, origin);
    expect(json).toEqual(serializeRecipe(state, 'wrapper'));
    expect(url).toMatch(/^https:\/\/studio\.example\/#share=[\w-]+$/);
    const hash = new URL(url ?? '').hash.slice(1);
    const copy = studioReducer(blank, await openSnapshot(hash));
    expect(JSON.parse(serializeRecipe(copy, 'wrapper'))).toEqual(JSON.parse(json));
    const edited = studioReducer(copy, { type: 'rename', name: 'Other' });
    expect(edited.config.recipe.name).toBe('Other');
    expect(state.config.recipe.name).toBe('雨 ✦');
  });

  it('offers just the complete file when the compressed link is too long', async () => {
    const name = Array.from({ length: 400 }, () => crypto.randomUUID()).join('');
    const state = studioReducer(blank, { type: 'rename', name });
    const { url, json } = await shareSnapshot(state, origin);
    expect(url).toBeUndefined();
    expect(JSON.parse(json)).toMatchObject({ name });
  });

  it('rejects damaged, unsafe or oversized input before opening a project', async () => {
    const { url } = await shareSnapshot(blank, origin);
    const truncated = new URL(url ?? '').hash.slice(1, -8);
    await expect(openSnapshot(truncated)).rejects.toThrow();
    await expect(openSnapshot('share=%%%')).rejects.toThrow();
    await expect(openSnapshot(fragment(' '.repeat(1024 * 1024 + 1)))).rejects.toThrow(/size limit/);
    const svg = '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>';
    const invalid = { $version: 1, layers: [{ type: 'image', src: svg }] };
    await expect(openSnapshot(fragment(JSON.stringify(invalid)))).rejects.toThrow();
  });
});
