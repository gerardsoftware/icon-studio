import type { Effect } from 'effect';

import { SharpImageEngine } from '#packaging/sharp-engine';
import { createRendererSession } from '#renderer/session';
import type { RenderingOptions, RendererSession } from '#renderer/session';

/** Runs `run` with the caller's session, or with a new one. */
export function withSession<A, E>(
  options: RenderingOptions,
  run: (session: RendererSession) => Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  return run(options.session ?? createRendererSession(SharpImageEngine, options.renderer));
}
