import { providers, state, Website } from '@alchemy.run/cloudflare';
import { Stack, Stage } from 'alchemy';
import { Effect } from 'effect';

import { SiteDomain } from './apps/web/src/lib/site.ts';

export default Stack(
  'IconStudio',
  {
    providers: providers(),
    state: state({ workerName: 'alchemy' }),
  },
  Effect.gen(function* () {
    const stage = yield* Stage;
    const site = yield* Website.StaticSite('Site', {
      name: stage === 'prod' ? 'icon-studio' : stage === 'preview' ? 'icon-studio-preview' : undefined,
      domain: stage === 'prod' ? SiteDomain : undefined,
      env: { NODE_ENV: 'production', VITE_DEPLOY_STAGE: stage },
      command: 'vp run --cache --filter @icon-studio/web... build',
      outdir: 'apps/web/dist/client',
      assets: { notFoundHandling: 'single-page-application' },
      dev: { command: 'vp run dev:web' },
    });

    return { home: site.url };
  }),
);
