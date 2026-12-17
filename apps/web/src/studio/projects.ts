import { digestSha256, encodeBase64, IconDocumentVersion } from '@icon-studio/core/browser';
import type { IconDocument } from '@icon-studio/core/browser';
import { createCollection, localOnlyCollectionOptions } from '@tanstack/react-db';
import { openDB } from 'idb';
import type { DBSchema, IDBPTransaction } from 'idb';

import { assetArtwork, studioAssets, usageCount } from '#studio/assets';
import { artworkBytes } from '#studio/recipe-export';
import { buildImportAction } from '#studio/import';
import { DefaultPreset } from '#presets/presets';
import { createStudioState, exportRecipeDocument, studioReducer } from '#studio/state';
import type { StudioState } from '#studio/state';
import type { StudioEngine } from '#engine/studio-engine';

export interface Project {
  id: string;
  name: string;
  modified: number;
  opened: number;
  thumbnail: string;
  layers: number;
}

interface StoredRecipe extends Omit<IconDocument, 'assets'> {
  readonly assets?: ReadonlyArray<{ name: string; hash: string; svg: boolean }>;
}

interface StoredDocument {
  readonly unused?: ReadonlyArray<string>;
  readonly guides?: StudioState['guides'];
  readonly locked?: ReadonlyArray<number>;
  readonly recipe: StoredRecipe;
  readonly hashes: ReadonlyArray<string>;
}

interface ProjectDatabase extends DBSchema {
  library: { key: string; value: Project };
  documents: { key: string; value: StoredDocument; indexes: { byAsset: string } };
  assets: { key: string; value: Blob };
}

interface ProjectSave {
  readonly document: StoredDocument;
  readonly blobs: ReadonlyMap<string, Blob>;
}

// TanStack DB passes transaction metadata through as unknown. Only Save carries a document.
function isProjectSave(metadata: unknown): metadata is ProjectSave {
  return typeof metadata === 'object' && metadata !== null && 'document' in metadata && 'blobs' in metadata;
}

// Hash and validate before opening the write transaction. IndexedDB can close a transaction
// while waiting for non-database work such as Web Crypto.
async function prepareSave(state: StudioState, locked: ReadonlyArray<number>) {
  const { guides } = state;
  const document = exportRecipeDocument(state, 'wrapper');
  // Unplaced assets stay in the project and participate in blob collection, but are omitted from recipe downloads.
  const unused = [...studioAssets(state.config).values()].filter((asset) => !usageCount(asset));
  const extras = Object.fromEntries(unused.map(({ name, source }) => [name, assetArtwork(state.files, source)]));
  await buildImportAction([{ path: 'icon.json', content: JSON.stringify(document) }]);
  const blobs = new Map<string, Blob>();
  const references = await Promise.all(
    Object.entries({ ...document.assets, ...extras }).map(async ([name, source]) => {
      const { type, bytes } = artworkBytes(name, source);
      const hash = await digestSha256(bytes);
      blobs.set(hash, new Blob([bytes], { type }));
      return { name, hash, svg: 'svg' in source };
    }),
  );
  // Preserve field order so Library downloads match the JSON displayed in Studio.
  const recipe = { ...document, assets: references.length ? references : undefined };
  return {
    document: { recipe, locked, guides, unused: unused.map((asset) => asset.name), hashes: [...blobs.keys()] },
    blobs,
  };
}

const ProjectStores = ['library', 'documents', 'assets'] as const;
type WriteTransaction = IDBPTransaction<ProjectDatabase, typeof ProjectStores, 'readwrite'>;

// Removing one reference must not invalidate another project using the same artwork.
// Update the reverse index and collect unreachable blobs in the same transaction.
async function replaceDocument(tx: WriteTransaction, id: string, save?: ProjectSave) {
  const documents = tx.objectStore('documents');
  const assets = tx.objectStore('assets');
  const previous = await documents.get(id);
  if (save) {
    await Promise.all(
      [...save.blobs].map(async ([hash, blob]) => {
        if ((await assets.getKey(hash)) === undefined) {
          await assets.add(blob, hash);
        }
      }),
    );
    await documents.put(save.document, id);
  } else {
    await documents.delete(id);
  }
  const index = documents.index('byAsset');
  await Promise.all(
    (previous?.hashes ?? []).map(async (hash) => {
      if (!save?.blobs.has(hash) && (await index.getKey(hash)) === undefined) {
        await assets.delete(hash);
      }
    }),
  );
}

// Keep the library query small. Read the embedded SVGs and raster files only on open or download.
export async function openProjectLibrary() {
  const db = await openDB<ProjectDatabase>('icon-studio', 2, {
    upgrade(database) {
      // A v1 database keeps its original projects and recipes stores untouched.
      database.createObjectStore('library', { keyPath: 'id' });
      database.createObjectStore('documents').createIndex('byAsset', 'hashes', { multiEntry: true });
      database.createObjectStore('assets');
    },
  });

  async function write(project: Project, metadata: unknown, previous?: number) {
    const save = isProjectSave(metadata) ? metadata : undefined;
    if (!save && previous !== project.modified) {
      throw new Error('Missing project contents.');
    }
    const tx = db.transaction(ProjectStores, 'readwrite');
    const index = tx.objectStore('library');
    const stored = await index.get(project.id);
    if (stored?.modified !== previous) {
      throw new Error('This project changed in another tab. Download your recipe before reopening the project.');
    }
    // Opening a project updates recency without changing its file or modification time.
    await Promise.all([save && replaceDocument(tx, project.id, save), index.put(project), tx.done]);
  }

  const projects = createCollection(
    localOnlyCollectionOptions<Project, string>({
      getKey: (project) => project.id,
      initialData: await db.getAll('library'),
      onInsert: async ({ transaction }) => {
        const { modified, metadata } = transaction.mutations[0];
        await write(modified, metadata);
      },
      onUpdate: async ({ transaction }) => {
        const { original, modified, metadata } = transaction.mutations[0];
        await write(modified, metadata, original.modified);
      },
      onDelete: async ({ transaction }) => {
        const { original } = transaction.mutations[0];
        const tx = db.transaction(ProjectStores, 'readwrite');
        const current = await tx.objectStore('library').get(original.id);
        if (current?.modified !== original.modified) {
          throw new Error('This project changed in another tab. Refresh the library before deleting it.');
        }
        await Promise.all([tx.objectStore('library').delete(original.id), replaceDocument(tx, original.id), tx.done]);
      },
    }),
  );
  await projects.preload();

  async function save(state: StudioState, thumbnail: string, id?: string) {
    const previous = id ? projects.get(id) : undefined;
    const now = Math.max(Date.now(), (previous?.modified ?? 0) + 1);
    const project: Project = {
      id: id ?? crypto.randomUUID(),
      name: state.config.recipe.name?.trim() || 'Untitled Icon',
      layers: state.config.recipe.layers?.length ?? 0,
      modified: now,
      opened: now,
      thumbnail,
    };
    const locked = state.initialLayers.flatMap((layer, index) => (state.locked?.has(layer) ? [index] : []));
    const metadata = await prepareSave(state, locked);
    const options = { metadata };
    const tx = id
      ? projects.update(id, options, (draft) => {
          Object.assign(draft, project);
        })
      : projects.insert(project, options);
    await tx.when('settled');
    return project.id;
  }

  async function readProject(id: string, includeUnused = false) {
    const tx = db.transaction(['documents', 'assets']);
    const document = await tx.objectStore('documents').get(id);
    if (!document || !projects.has(id)) {
      throw new Error('This project is not saved in this browser. Open its icon.json to import a copy.');
    }
    const references =
      document.recipe.assets &&
      (await Promise.all(
        document.recipe.assets
          .filter(({ name }) => includeUnused || !document.unused?.includes(name))
          .map(async ({ name, hash, svg }) => {
            const blob = await tx.objectStore('assets').get(hash);
            if (!blob) {
              throw new Error(`Missing artwork for "${name}". Reimport the original icon.json to restore it.`);
            }
            const source = svg
              ? { svg: await blob.text() }
              : { src: `data:${blob.type};base64,${encodeBase64(new Uint8Array(await blob.arrayBuffer()))}` };
            return [name, source] as const;
          }),
      ));
    const assets = references?.length ? Object.fromEntries(references) : undefined;
    // This IndexedDB store also contains pre-release saves of the same format.
    const { $schema, $version = IconDocumentVersion, ...recipe } = document.recipe;
    const portable = { $schema, $version, ...recipe, assets };
    if ('version' in portable) {
      delete portable.version;
    }
    return { content: `${JSON.stringify(portable, null, 2)}\n`, locked: document.locked, guides: document.guides };
  }

  async function open(id: string) {
    const { content, locked, guides } = await readProject(id, true);
    const action = await buildImportAction([{ path: 'icon.json', content }]);
    const state = studioReducer(createStudioState(DefaultPreset), action);
    await projects
      .update(id, (project) => {
        project.opened = Date.now();
      })
      .when('settled');
    return {
      ...state,
      guides,
      locked: locked?.length ? new Set(state.initialLayers.filter((_, index) => locked.includes(index))) : undefined,
      past: [],
    };
  }

  return {
    projects,
    save,
    read: async (id: string) => (await readProject(id)).content,
    open,
    remove: async (id: string) => {
      await projects.delete(id).when('settled');
    },
    close: () => db.close(),
  };
}

export type ProjectLibrary = Awaited<ReturnType<typeof openProjectLibrary>>;

export async function projectThumbnail(engine: StudioEngine, state: StudioState) {
  try {
    const { size, rgba } = await engine.renderThumbnail(state.config, state.files, 192);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    if (!context) {
      return '';
    }
    context.putImageData(new ImageData(rgba, size, size), 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    // A failed preview should never prevent saving the editable document.
    return '';
  }
}
