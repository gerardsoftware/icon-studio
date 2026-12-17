import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../dist/client/', import.meta.url);
const read = (path) => readFile(new URL(path, root));
const bundle = JSON.parse(await read('.vite/manifest.json'));
const manifest = JSON.parse(await read('manifest.webmanifest'));
const files = new Set([
  'index.html',
  'manifest.webmanifest',
  'favicon.ico',
  'favicon.svg',
  'favicon-16.png',
  'favicon-32.png',
  'apple-touch-icon.png',
  ...manifest.icons.map((icon) => icon.src),
]);

function include(chunk) {
  if (files.has(chunk.file)) {
    return;
  }
  files.add(chunk.file);
  for (const asset of [...(chunk.assets ?? []), ...(chunk.css ?? [])]) {
    files.add(asset);
  }
  for (const dependency of chunk.imports ?? []) {
    include(bundle[dependency]);
  }
  // Recipe displays JSON with the two Pierre themes. Skip the hundreds of optional highlighter packs.
  for (const dependency of chunk.dynamicImports ?? []) {
    const child = bundle[dependency];
    const catalog = /\/(langs\.mjs|themes\.js|themes\/loader\.js)$/.test(chunk.src);
    if (!catalog || /\/(json|pierre-light|pierre-dark|core)-[a-zA-Z0-9_-]{8}\.js$/.test(child.file)) {
      include(child);
    }
  }
}

for (const chunk of Object.values(bundle)) {
  if (chunk.isEntry || /\.(css|woff2)$/.test(chunk.file)) {
    include(chunk);
  }
}
const hash = createHash('sha256');
for (const file of files) {
  hash.update(file).update(await read(file));
}
const worker = await readFile(new URL('worker.js', import.meta.url), 'utf8');
const assets = JSON.stringify(Array.from(files, (file) => '/' + file));
const revision = hash.update(worker).digest('hex').slice(0, 16);
await writeFile(
  new URL('sw.js', root),
  `self.studioCache = { revision: '${revision}', assets: ${assets} };\n${worker}`,
);
