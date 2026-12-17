import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { deleteDB, openDB } from 'idb';
import { DefaultPreset, getPreset } from '#presets/presets';
import { studioAssets } from '#studio/assets';
import { buildImportAction } from '#studio/import';
import { openProjectLibrary } from '#studio/projects';
import type { ProjectLibrary } from '#studio/projects';
import { createStudioState, isLocked, serializeRecipe, studioReducer } from '#studio/state';

const libraries: Array<ProjectLibrary> = [];
async function connect() {
  const library = await openProjectLibrary();
  libraries.push(library);
  return library;
}

afterEach(async () => {
  for (const library of libraries.splice(0)) {
    library.close();
  }
  await deleteDB('icon-studio');
});

const blank = createStudioState(DefaultPreset);

describe('local project library', () => {
  it('reopens self-contained artwork by UUID and updates the same record on Save', async () => {
    const glass = getPreset('glass-layers');
    if (!glass) {
      throw new Error('Missing glass preset');
    }
    const library = await connect();
    const id = await library.save(createStudioState(glass), 'first');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const reopened = await connect();
    expect(JSON.parse(await reopened.read(id))).toMatchObject({ $version: 1 });
    const initial = reopened.projects.get(id);
    const state = await reopened.open(id);
    expect(state.past).toEqual([]);
    expect(state.config.recipe.layers?.[0]).toMatchObject({ src: glass.files['accent.svg'] });
    expect(reopened.projects.get(id)?.modified).toBe(initial?.modified);
    const edited = studioReducer(state, { type: 'rename', name: 'Rain' });
    expect(await reopened.save(edited, 'second', id)).toBe(id);
    const reloaded = await connect();
    expect(reloaded.projects.size).toBe(1);
    expect(reloaded.projects.get(id)).toMatchObject({ name: 'Rain', layers: 2, thumbnail: 'second' });
    expect((await reloaded.open(id)).config.recipe.name).toBe('Rain');
  });

  it('preserves the recipe schema reference through import, edits, local saves and download', async () => {
    const doc = { $schema: './icon.schema.json', $version: 1, layers: [] };
    const action = await buildImportAction([{ path: 'icon.json', content: JSON.stringify(doc) }]);
    const edited = studioReducer(studioReducer(blank, action), { type: 'rename', name: 'Beacon' });
    const library = await connect();
    const id = await library.save(edited, '');
    const reopened = await library.open(id);
    expect(JSON.parse(serializeRecipe(reopened, 'wrapper'))).toEqual({ ...doc, name: 'Beacon' });
  });

  it('opens earlier local saves with the current document keys', async () => {
    const library = await connect();
    const id = await library.save(blank, '');
    const db = await openDB('icon-studio');
    try {
      await db.put('documents', { recipe: { version: 1, name: 'Existing', layers: [] }, hashes: [] }, id);
      expect(JSON.parse(await library.read(id))).toEqual({ $version: 1, name: 'Existing', layers: [] });
      expect((await library.open(id)).config.recipe.name).toBe('Existing');
    } finally {
      db.close();
    }
  });

  it('keeps identically named projects separate, and removes the selected record and recipe', async () => {
    const library = await connect();
    const first = await library.save(blank, '');
    const second = await library.save(blank, '');
    expect(first).not.toBe(second);
    await library.remove(first);
    const reloaded = await connect();
    await expect(reloaded.open(first)).rejects.toThrow('not saved in this browser');
    expect(reloaded.projects.size).toBe(1);
    expect(reloaded.projects.has(second)).toBe(true);
  });

  it('shares immutable artwork across projects and removes only unreferenced blobs', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path d="M0 0L48 48H0Z"/></svg>';
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
    const vector = studioReducer(blank, {
      type: 'add-layer',
      name: 'Mark',
      file: { path: 'mark.svg', content: svg },
    });
    const artwork = studioReducer(vector, {
      type: 'add-layer',
      name: 'Texture',
      file: { path: 'texture.png', content: Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0)) },
    });
    const library = await connect();
    const first = await library.save(artwork, '');
    const second = await library.save(artwork, '');
    const db = await openDB('icon-studio');
    try {
      expect(await db.count('assets')).toBe(2);
      const saved = JSON.stringify(await db.get('documents', first));
      expect(saved).not.toContain(png);
      expect(saved).not.toContain('<svg');
      const download = await library.read(second);
      expect(download).toContain(JSON.stringify(svg));
      expect(download).toContain(`data:image/png;base64,${png}`);
      expect(download).toBe(serializeRecipe(artwork, 'wrapper'));

      await library.save(vector, '', first);
      expect(await db.count('assets')).toBe(2);
      expect((await library.open(second)).config.recipe.layers).toHaveLength(2);
      await library.remove(second);
      expect(await db.count('assets')).toBe(1);
      expect((await library.open(first)).config.recipe.layers).toHaveLength(1);
      await library.save(blank, '', first);
      expect(await db.count('assets')).toBe(0);
    } finally {
      db.close();
    }
  });

  it('keeps the saved version if new artwork is missing or a different tab has edited it', async () => {
    const library = await connect();
    const id = await library.save(blank, '');
    const other = await connect();
    const missing = { ...blank, config: { ...blank.config, recipe: { layers: [{ name: 'Lost', src: 'lost.svg' }] } } };
    await expect(library.save(missing, '', id)).rejects.toThrow('lost.svg');
    const edit = studioReducer(blank, { type: 'rename', name: 'Updated' });
    await library.save(edit, '', id);
    await expect(other.save(blank, '', id)).rejects.toThrow('changed in another tab');
    await expect(other.remove(id)).rejects.toThrow('changed in another tab');
    const reloaded = await connect();
    expect((await reloaded.open(id)).config.recipe.name).toBe('Updated');
  });
});

it('keeps locks in local projects and out of exported recipes', async () => {
  const preset = getPreset('glass-layers');
  if (!preset) {
    throw new Error('Missing glass preset');
  }
  const initial = createStudioState(preset);
  const lock = { type: 'toggle-lock', index: 0 } as const;
  const protectedState = studioReducer(initial, lock);
  expect(serializeRecipe(protectedState, 'wrapper')).toBe(serializeRecipe(initial, 'wrapper'));
  const library = await connect();
  const id = await library.save(protectedState, '');
  const restored = await (await connect()).open(id);
  expect(isLocked(restored, 0)).toBe(true);
  expect(isLocked(restored, 1)).toBe(false);
  const move = { type: 'update-layout', index: 0, layout: { x: 30 } } as const;
  expect(studioReducer(restored, move).config).toEqual(restored.config);
  expect(studioReducer(studioReducer(restored, lock), move).config.recipe.layers?.[0]).toMatchObject({
    layout: { x: 30 },
  });
});

it('saves custom guides with a local project, supports undo and leaves exported artwork unchanged', async () => {
  const guides = [
    { axis: 'x', position: 0.25 },
    { axis: 'y', position: 0.125 },
  ] as const;
  const edited = studioReducer(blank, { type: 'set-guides', guides });
  const library = await connect();
  const id = await library.save(edited, '');
  const opened = await (await connect()).open(id);
  expect(opened.guides).toEqual(guides);
  expect(serializeRecipe(opened, 'wrapper')).toEqual(serializeRecipe(blank, 'wrapper'));
  const cleared = studioReducer(opened, { type: 'set-guides', guides: [] });
  expect(cleared.guides).toBeUndefined();
  expect(studioReducer(cleared, { type: 'undo' }).guides).toEqual(guides);
});

it('retains unused assets on local save without adding them to the portable recipe', async () => {
  const library = await connect();
  const doc = {
    $version: 1,
    name: 'Shapes',
    layers: [],
    assets: { spare: { svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>' } },
  };
  const state = studioReducer(blank, await buildImportAction([{ path: 'icon.json', content: JSON.stringify(doc) }]));
  const id = await library.save(state, 'thumbnail');
  const reopened = await library.open(id);
  expect([...studioAssets(reopened.config).values()]).toMatchObject([{ name: 'spare', instances: [] }]);
  expect(JSON.parse(await library.read(id))).not.toHaveProperty('assets');
});
