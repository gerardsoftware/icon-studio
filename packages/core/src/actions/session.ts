import { Effect } from 'effect';

import { createSharpImageEngine } from '#packaging/sharp-engine';
import { createRendererSession } from '#renderer/session';
import type { RenderingOptions, RendererSession } from '#renderer/session';

/** Runs `run` with the caller's session, or with a new one. */
export function withSession<A, E>(
  options: RenderingOptions,
  run: (session: RendererSession) => Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  if (options.session) {
    return run(options.session);
  }
  // The engine owns the float export prefix and raster caches. Scope it to
  // this build, so long-lived Node processes can collect those too.
  return Effect.suspend(() => {
    const session = createRendererSession(createSharpImageEngine(), options.renderer);
    return run(session).pipe(Effect.ensuring(Effect.sync(() => session.clearCache?.())));
  });
}
