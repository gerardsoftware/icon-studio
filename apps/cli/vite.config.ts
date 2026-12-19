import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vite-plus';

import { OpenPencilModules, RendererAliases, rendererSideEffects } from '../../scripts/renderer/bundle.ts';

export default defineConfig({
  pack: {
    entry: ['src/index.ts', 'src/bin.ts'],
    // Compile from source so the notices plugin sees each dependency of the
    // renderer. Importing pre-bundled core would hide its third-party modules.
    deps: {
      neverBundle: ['@acemir/cssom'],
      alwaysBundle: ['effect', '@icon-studio/core', OpenPencilModules],
      dts: { alwaysBundle: ['@icon-studio/core'] },
    },
    inputOptions: {
      resolve: { alias: RendererAliases, conditionNames: ['@icon-studio/source', 'node', 'import', 'default'] },
      treeshake: { moduleSideEffects: rendererSideEffects },
    },
    plugins: [
      {
        name: 'icon-studio:bundled-notices',
        generateBundle(_, bundle) {
          const packages = new Map<string, string>();
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== 'chunk') {
              continue;
            }
            for (const id of chunk.moduleIds) {
              const match = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(id);
              if (match?.[1] && match[2]) {
                packages.set(match[2], match[1]);
              }
            }
          }
          const notices = [];
          for (const [name, cwd] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
            const files = globSync(['LICENSE', 'license', 'LICENSE.*', 'LICENSES/*.txt'], { cwd });
            if (!files.length) {
              throw new Error(`Missing license for bundled package ${name}`);
            }
            notices.push(name, ...files.sort().map((file) => readFileSync(join(cwd, file), 'utf8')));
          }
          this.emitFile({ type: 'asset', fileName: 'bundled-notices.txt', source: notices.join('\n\n') });
        },
      },
    ],
    format: 'esm',
    platform: 'node',
    dts: { generator: 'tsrs' },
    fixedExtension: false,
  },
});
