import tailwindcss from '@tailwindcss/vite';
import { tanstackStart } from '@tanstack/react-start/plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite-plus';

const SourceCondition = '@icon-studio/source';

export default defineConfig({
  server: { port: 12_704 },
  plugins: [tanstackStart({ spa: { enabled: true, prerender: { outputPath: '/index' } } }), viteReact(), tailwindcss()],
  resolve: { conditions: [SourceCondition, ...defaultClientConditions] },
  worker: { format: 'es' },
  build: {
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
