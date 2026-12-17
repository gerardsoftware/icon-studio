import { decodeDataUrl } from '@icon-studio/core/browser';
import type { IconDocument } from '@icon-studio/core/browser';

export type AssetMode = 'embedded' | 'linked';
export type Artwork = NonNullable<IconDocument['assets']>[string];

function artworkType(source: Artwork) {
  return 'svg' in source ? 'image/svg+xml' : /^data:([^;,]+)/i.exec(source.src)?.[1]?.toLowerCase();
}

export function artworkBytes(name: string, source: Artwork) {
  const type = artworkType(source);
  if (!type) {
    throw new Error(`Missing embedded artwork for ${name}`);
  }
  const bytes = 'svg' in source ? new TextEncoder().encode(source.svg) : decodeDataUrl(source.src).slice();
  return { type, bytes };
}

const extensions = new Map([
  ['image/svg+xml', 'svg'],
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
]);

// The recipe's IDs are case sensitive. The filesystem where a ZIP is extracted might not be.
export function assetPath(name: string, extension: string, used: Set<string>) {
  const stem = name.replaceAll(/[^a-zA-Z0-9_-]/g, '-').slice(0, 120) || 'asset';
  const base = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(stem) ? '_' + stem : stem;
  let path = `assets/${base}.${extension}`;
  for (let i = 2; used.has(path.toLowerCase()); i++) {
    path = `assets/${base}-${i}.${extension}`;
  }
  used.add(path.toLowerCase());
  return path;
}

/** Keep the writer's asset IDs and layer references, including shared artwork and Dark overrides. */
export function planRecipeExport(document: IconDocument, mode: AssetMode, includeSchema = !!document.$schema) {
  const { $schema: originalSchema, ...recipe } = document;
  const schema = includeSchema ? (originalSchema ?? './icon.schema.json') : undefined;
  const bundleSchema = schema === './icon.schema.json' || schema === 'icon.schema.json';
  const entries = Object.entries(document.assets ?? {});
  const files = new Map<string, Artwork>();
  const used = new Set<string>();
  const missing = entries.find(([, source]) => !extensions.has(artworkType(source) ?? ''));
  const reason = !entries.length
    ? 'No image files to link. Shapes stay in icon.json.'
    : missing
      ? `Cannot link ${missing[0]}. Check the source file.`
      : undefined;
  const linked = mode === 'linked' && !reason;
  const assets = entries.map(([name, source]) => {
    const extension = extensions.get(artworkType(source) ?? '');
    const path = extension ? assetPath(name, extension, used) : undefined;
    if (linked && path) {
      files.set(path, source);
    }
    return { name, path, source };
  });
  const output = { $schema: schema, ...recipe };
  if (linked) {
    output.assets = Object.fromEntries(assets.flatMap(({ name, path }) => (path ? [[name, { src: path }]] : [])));
  }
  return {
    text: JSON.stringify(output, null, 2) + '\n',
    count: entries.length,
    files,
    reason,
    schema,
    bundleSchema,
    assets,
    zip: bundleSchema || linked,
  };
}

export async function recipeZip({ text, files, bundleSchema }: ReturnType<typeof planRecipeExport>) {
  const { zipSync } = await import('fflate');
  const contents = new Map<string, Uint8Array>();
  contents.set('icon.json', new TextEncoder().encode(text));
  if (bundleSchema) {
    const { default: schema } = await import('../../../../docs/icon.schema.json?raw');
    contents.set('icon.schema.json', new TextEncoder().encode(schema));
  }
  for (const [path, source] of files) {
    contents.set(path, artworkBytes(path, source).bytes);
  }
  return zipSync(Object.fromEntries(contents), { level: 1 });
}
