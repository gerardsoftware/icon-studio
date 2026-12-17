import cloudflare from '@cloudflare/oxlint-config/vite-plus';
import { defaultServerConditions, defineConfig } from 'vite-plus';

// Workspace packages export `src/` under this condition, so tests never run against stale `dist/` output.
const SourceCondition = '@icon-studio/source';

export default defineConfig({
  lint: {
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: [
      ...cloudflare.ignorePatterns,
      'dist/**',
      'packages/*/dist/**',
      'examples/**/dist/**',
      'apps/*/dist/**',
      'apps/*/src/routeTree.gen.ts',
      'apps/*/.tanstack/**',
      '.tanstack/**',
    ],
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    printWidth: 120,
    singleQuote: true,
    ignorePatterns: [
      'pnpm-lock.yaml',
      'apps/web/public/manifest.webmanifest',
      'dist/**',
      'packages/*/dist/**',
      'examples/**/dist/**',
      'apps/*/dist/**',
      'apps/*/src/routeTree.gen.ts',
      'apps/*/.tanstack/**',
      '.tanstack/**',
    ],
  },
  staged: {
    '*': 'vp check --fix',
  },
  ssr: {
    resolve: {
      conditions: [SourceCondition, ...defaultServerConditions],
    },
  },
  test: {
    include: ['packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
  },
});
