import type { ImageEngine } from '#image-engine';
import { applyCircleMaskInPlace } from '#packaging/pixel-engine';
import { decodePng, readPngSize } from '#packaging/png';
import type { AppearanceMode, EnclosurePolicy, NativeRecipe } from '#recipe/schema';

export interface RendererInfo {
  readonly renderer: string;
  readonly mode: string;
  readonly version?: string;
  readonly liquidGlassSpec?: string;
}

export interface IconRenderOptions {
  /** Output edge in pixels. */
  readonly size: number;
  readonly mode: AppearanceMode;
  /** Draw only the resolved layers. A full-bleed plate, when needed, is already in the layer stack. */
  readonly bare: boolean;
  /** Keep the squircle mask but skip its lighting on a flat export. */
  readonly flat?: boolean;
  /** Core applies a circular mask after rendering the full-bleed layers. */
  readonly enclosure?: EnclosurePolicy;
  readonly adaptDarkArtwork?: boolean;
}

/** Each frame owns its straight RGBA buffer so the worker can transfer it to the canvas. */
export type PreviewRenderer = (
  recipe: NativeRecipe,
  options: IconRenderOptions,
) => Promise<Uint8ClampedArray<ArrayBuffer>>;

/** Renders a resolved composition. Core handles variant planning, caching and platform packaging. */
export interface IconRenderer {
  readonly info: RendererInfo;
  /** Return a square PNG at the requested size. Reject unsupported materials or appearances. */
  readonly renderPng: (recipe: NativeRecipe, options: IconRenderOptions, engine: ImageEngine) => Promise<Uint8Array>;
  /** Optional fast path for interactive edits, with its own per-editor cache. */
  readonly createPreview?: (engine: ImageEngine) => PreviewRenderer;
}

export async function renderCheckedPng(
  renderer: IconRenderer,
  recipe: NativeRecipe,
  options: IconRenderOptions,
  engine: ImageEngine,
): Promise<Uint8Array> {
  const png = await renderer.renderPng(recipe, options, engine);
  const dimensions = readPngSize(png);
  if (dimensions?.width !== options.size || dimensions.height !== options.size) {
    const actual = dimensions ? `${dimensions.width} × ${dimensions.height}` : 'an invalid PNG';
    throw new Error(`${renderer.info.renderer} returned ${actual}, expected a ${options.size} × ${options.size} PNG`);
  }
  return options.enclosure === 'circle' ? engine.applyCircleMask(png, options.size) : png;
}

/** Renderers without a fast path preview their own PNG output. */
export function createPreviewRenderer(engine: ImageEngine, renderer: IconRenderer): PreviewRenderer {
  const preview = renderer.createPreview?.(engine);
  return async (recipe, options) => {
    if (!preview) {
      return decodePng(await renderCheckedPng(renderer, recipe, options, engine)).data;
    }
    const rgba = await preview(recipe, options);
    if (rgba.length !== options.size * options.size * 4) {
      throw new Error(
        `${renderer.info.renderer} returned the wrong number of RGBA samples for a ${options.size}px preview`,
      );
    }
    if (options.enclosure === 'circle') {
      applyCircleMaskInPlace(rgba, options.size);
    }
    return rgba;
  };
}
