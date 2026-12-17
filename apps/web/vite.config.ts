import { readFile } from 'node:fs/promises';
import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { TanStackVitePWAPlugin } from '@vite-pwa/tanstack';
import { Schema } from 'effect';
import { defaultClientConditions, defineConfig } from 'vite-plus';
import type { Plugin, PluginOption } from 'vite-plus';

const SourceCondition = '@icon-studio/source';

const ViteManifestChunkSchema = Schema.Struct({
  file: Schema.String,
  src: Schema.optional(Schema.String),
  isEntry: Schema.optional(Schema.Boolean),
  assets: Schema.optional(Schema.Array(Schema.String)),
  css: Schema.optional(Schema.Array(Schema.String)),
  imports: Schema.optional(Schema.Array(Schema.String)),
  dynamicImports: Schema.optional(Schema.Array(Schema.String)),
});
type ViteManifestChunk = typeof ViteManifestChunkSchema.Type;
const ViteManifestSchema = Schema.Record(Schema.String, ViteManifestChunkSchema);
const decodeManifest = Schema.decodeUnknownSync(ViteManifestSchema);

async function reachableAssets(): Promise<Set<string>> {
  const bundle = decodeManifest(
    JSON.parse(await readFile(new URL('./dist/client/.vite/manifest.json', import.meta.url), 'utf8')),
  );
  const files = new Set<string>();

  function include(chunk: ViteManifestChunk | undefined) {
    if (!chunk || files.has(chunk.file)) {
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
      const catalog = chunk.src !== undefined && /\/(langs\.mjs|themes\.js|themes\/loader\.js)$/.test(chunk.src);
      if (!catalog || (child && /\/(json|pierre-light|pierre-dark|core)-[a-zA-Z0-9_-]{8}\.js$/.test(child.file))) {
        include(child);
      }
    }
  }

  for (const chunk of Object.values(bundle)) {
    if (chunk.isEntry || /\.(css|woff2)$/.test(chunk.file)) {
      include(chunk);
    }
  }

  return files;
}

function isVitePlugin(option: PluginOption): option is Plugin {
  return Boolean(option && typeof option === 'object' && !Array.isArray(option) && 'name' in option);
}

function clientOnlyPwa(): Array<PluginOption> {
  const plugins = TanStackVitePWAPlugin({
    manifest: false,
    registerType: 'prompt',
    generateSW: {
      cleanupOutdatedCaches: true,
      globPatterns: ['**/*.{js,css,html,woff2,ico,svg,png,webmanifest}'],
      globIgnores: ['og.png', 'twitter.png', 'head.html', '.vite/**'],
      navigateFallback: '/',
      navigateFallbackAllowlist: [/^\/(?:(?:design|build|recipe)(?:\/[^/]+)?\/?)?$/],
      manifestTransforms: [
        async (entries) => {
          const allowed = await reachableAssets();
          return {
            manifest: entries.filter((entry) => {
              const path = entry.url.replace(/^\//, '');
              return !path.startsWith('assets/') || allowed.has(path);
            }),
            warnings: [],
          };
        },
      ],
    },
  });
  // TanStack Start also resolves an SSR environment (`dist/server`), which otherwise
  // runs `unplugin-pwa:main`'s `configResolved` last and overwrites `globDirectory`.
  return plugins.map((plugin): PluginOption => {
    if (!isVitePlugin(plugin) || plugin.name !== 'unplugin-pwa:main') {
      return plugin;
    }
    const original = plugin.configResolved;
    if (typeof original !== 'function') {
      return plugin;
    }
    return {
      ...plugin,
      async configResolved(config) {
        if (config.build.ssr) {
          return;
        }
        await original.call(this, config);
      },
    };
  });
}

export default defineConfig({
  server: { port: 12_704 },
  plugins: [
    tanstackStart({ spa: { enabled: true, prerender: { outputPath: '/index' } } }),
    viteReact(),
    tailwindcss(),
    clientOnlyPwa(),
  ],
  environments: {
    client: { build: { outDir: 'dist/client' } },
    ssr: { build: { outDir: 'dist/server' } },
  },
  resolve: { conditions: [SourceCondition, ...defaultClientConditions] },
  worker: { format: 'es' },
  build: {
    outDir: 'dist/client',
    manifest: true,
    rolldownOptions: {
      output: {
        // Keeps each vendor in its own chunk, so no single chunk crosses the size warning.
        codeSplitting: {
          groups: [
            { name: 'effect', test: /node_modules[\\/]effect[\\/]/ },
            { name: 'icon-core', test: /packages[\\/]core[\\/]/ },
            { name: 'tanstack-db', test: /node_modules[\\/]@tanstack[\\/](?:react-)?db[\\/]/ },
            { name: 'ui-sdk', test: /node_modules[\\/]@ui-sdk[\\/]/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
});
