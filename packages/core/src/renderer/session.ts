import { Effect } from 'effect';

import { RenderError } from '#errors';
import type { ImageEngine } from '#image-engine';
import type { RenderVariant, ResolvedRecipe } from '#recipe/resolve';
import type { TargetName } from '#recipe/schema';
import { renderAppleIconBundle } from './apple-icon.ts';
import type { AppleIconBundle } from './apple-icon.ts';
import { LiquidGlassRenderer } from './icon-renderer.ts';
import { renderCheckedPng } from './renderer.ts';
import type { IconRenderer, RendererInfo } from './renderer.ts';

export const DefaultRenderer = LiquidGlassRenderer;

/** Renderer settings shared by the actions that render. */
export interface RenderingOptions {
  /** A session to reuse, so its render cache lasts across calls, such as watch-mode rebuilds. */
  readonly session?: RendererSession;
  /** Renderer for a new session. An existing session keeps its own renderer. */
  readonly renderer?: IconRenderer;
}

export interface RenderedImage {
  readonly variantKey: string;
  readonly size: number;
  readonly png: Uint8Array;
  /** True when an earlier render with the same `variantKey` was reused. */
  readonly cached: boolean;
  readonly warnings: ReadonlyArray<string>;
}

export interface RendererSession {
  readonly renderVariant: (variant: RenderVariant) => Effect.Effect<RenderedImage, RenderError>;
  readonly exportAppleIcon: (
    resolved: ResolvedRecipe,
    target?: TargetName,
  ) => Effect.Effect<AppleIconBundle, RenderError>;
  /** Release cached PNGs. In-flight callers still receive their results. */
  readonly clearCache?: () => void;
  readonly getInfo: () => RendererInfo;
  /** The engine that draws and encodes this session's renders; packagers reuse it. */
  readonly engine: ImageEngine;
}

// Leave room for several high-entropy 1024px masters shared across targets
// in either host. This limits retained PNG bytes, with no up-front allocation.
const DefaultCacheBytes = 24 * 1024 * 1024;
const MaxCacheEntries = 128;
const MinSize = 16;
const MaxSize = 4096;

/** Bind one renderer to an image engine and share identical in-flight and completed renders within this session. */
export function createRendererSession(
  engine: ImageEngine,
  renderer: IconRenderer = DefaultRenderer,
  { maxCacheBytes = DefaultCacheBytes }: { readonly maxCacheBytes?: number } = {},
): RendererSession {
  if (!Number.isSafeInteger(maxCacheBytes) || maxCacheBytes < 0) {
    throw new RangeError('maxCacheBytes must be a non-negative safe integer');
  }
  const inflight = new Map<string, Promise<Uint8Array>>();
  const cache = new Map<string, Uint8Array>();
  let bytes = 0;

  function clearCache() {
    cache.clear();
    inflight.clear();
    bytes = 0;
  }

  function render(variant: RenderVariant) {
    const key = variant.variantKey;
    const pending = renderCheckedPng(renderer, variant.recipe, variant, engine)
      .then((png) => {
        if (inflight.get(key) === pending && png.buffer.byteLength <= maxCacheBytes) {
          cache.set(key, png);
          bytes += png.buffer.byteLength;
          for (const [oldest, value] of cache) {
            if (bytes <= maxCacheBytes && cache.size <= MaxCacheEntries) {
              break;
            }
            cache.delete(oldest);
            bytes -= value.buffer.byteLength;
          }
        }
        return png;
      })
      .finally(() => {
        if (inflight.get(key) === pending) {
          inflight.delete(key);
        }
      });
    inflight.set(key, pending);
    return pending;
  }

  const renderVariant = Effect.fn('renderVariant')(function* (variant: RenderVariant) {
    if (!Number.isInteger(variant.size) || variant.size < MinSize || variant.size > MaxSize) {
      return yield* Effect.fail(
        new RenderError({
          code: 'invalid_recipe',
          message: `Render size must be an integer from ${MinSize} to ${MaxSize}; got ${variant.size}`,
        }),
      );
    }
    const key = variant.variantKey;
    const known = cache.get(key);
    if (known) {
      cache.delete(key);
      cache.set(key, known);
    }
    const active = inflight.get(key);
    const png =
      known ??
      (yield* Effect.tryPromise({
        try: () => active ?? render(variant),
        catch: (cause) =>
          new RenderError({
            code: 'renderer_error',
            message: `Could not render ${variant.size}px ${variant.mode}: ${getMessage(cause)}`,
          }),
      }));
    return {
      variantKey: variant.variantKey,
      size: variant.size,
      png,
      cached: known !== undefined || active !== undefined,
      warnings: variant.warnings,
    };
  });

  return {
    renderVariant,
    clearCache,
    exportAppleIcon: (resolved, target) => exportAppleIcon(engine, resolved, target),
    getInfo: () => ({ ...renderer.info }),
    engine,
  };
}

function exportAppleIcon(engine: ImageEngine, resolved: ResolvedRecipe, target?: TargetName) {
  return Effect.tryPromise({
    try: () => renderAppleIconBundle(engine, resolved, target),
    catch: (cause) =>
      new RenderError({ code: 'renderer_error', message: `Could not export the .icon bundle: ${getMessage(cause)}` }),
  });
}

/** Opens a renderer session as an effect, for callers that compose sessions with other effects. */
export function openRendererSession(engine: ImageEngine, renderer?: IconRenderer): Effect.Effect<RendererSession> {
  return Effect.sync(() => createRendererSession(engine, renderer));
}

function getMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
