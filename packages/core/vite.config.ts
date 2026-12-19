import { defineConfig } from 'vite-plus';

import { OpenPencilModules, RendererAliases, rendererSideEffects } from '../../scripts/renderer/bundle.ts';

export default defineConfig({
  pack: {
    entry: ['src/index.ts', 'src/browser.ts'],
    // Loading OpenPencil's unbundled module graph pulls in the whole editor
    // at the first preview. Keep WASM external to retain package-relative URLs.
    deps: {
      neverBundle: ['@acemir/cssom'],
      alwaysBundle: [OpenPencilModules],
    },
    inputOptions: {
      resolve: { alias: RendererAliases },
      treeshake: { moduleSideEffects: rendererSideEffects },
    },
    format: 'esm',
    platform: 'node',
    dts: { generator: 'tsrs' },
    fixedExtension: false,
  },
});
