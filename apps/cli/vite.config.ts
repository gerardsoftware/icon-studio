import { defineConfig } from 'vite-plus';

export default defineConfig({
  pack: {
    entry: ['src/index.ts', 'src/bin.ts'],
    deps: { alwaysBundle: ['@icon-studio/core'], dts: { alwaysBundle: ['@icon-studio/core'] } },
    format: 'esm',
    platform: 'node',
    dts: { generator: 'tsrs' },
    fixedExtension: false,
  },
});
