// Runs in Node during the client build, with the same recipe projection and
// preview renderer as the worker. Only the bundled presets have static previews.
import {
  createBrowserImageEngine,
  createPreviewRenderer,
  DefaultRenderer,
  deriveRenderVariant,
  encodePng,
  resolveRecipeFromMemory,
} from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { renderConfigText } from '#studio/state';
import { Presets } from './presets.ts';

const size = 128;
const draw = createPreviewRenderer(createBrowserImageEngine(), DefaultRenderer);
const thumbnails: Record<string, string> = {};

for (const preset of Presets) {
  const files = new Map(Object.entries(preset.files));
  const resolved = await Effect.runPromise(resolveRecipeFromMemory(renderConfigText(preset.config), files));
  const variant = deriveRenderVariant(resolved, { size, enclosure: 'squircle', design: 'default' });
  const rgba = await draw(variant.recipe, variant);
  thumbnails[preset.id] = Buffer.from(encodePng(rgba, size, size)).toString('base64');
}

process.stdout.write(JSON.stringify(thumbnails));
