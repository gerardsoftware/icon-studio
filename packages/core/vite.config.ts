import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    entry: ['src/index.ts', 'src/browser.ts'],
    format: 'esm',
    platform: 'node',
    dts: { generator: 'tsrs' },
    fixedExtension: false,
  },
});
