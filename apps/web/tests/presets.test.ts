import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { parseRecipeDocument } from '@icon-studio/core/browser';
import { Effect } from 'effect';
import { describe, expect, it } from 'vite-plus/test';

import { Presets, getPreset } from '#presets/presets';
import { createStudioState } from '#studio/state';
import { checkRecipe } from '#studio/validation';

const ExamplesDir = path.resolve(import.meta.dirname, '../../../examples');

describe('presets', () => {
  it.each(Presets.map((preset) => [preset.label, preset] as const))('%s resolves and validates', async (_, preset) => {
    const check = await checkRecipe(createStudioState(preset));

    expect(check).toMatchObject({ ok: true });
    if (check.ok) {
      expect(check.report.iconName).toBe(preset.config.recipe.name);
      expect(check.report.favicon.vector).toBe(true);
    }
  });

  it.each([
    ['glass-layers', 'glass-layers'],
    ['minimal', 'minimal'],
  ])('%s shares its layers with examples/%s', async (id, example) => {
    const preset = getPreset(id);
    if (!preset) {
      throw new Error(`Missing preset "${id}"`);
    }
    const dir = path.join(ExamplesDir, example);
    const document: unknown = JSON.parse(await readFile(path.join(dir, 'icon.json'), 'utf8'));
    const { config } = await Effect.runPromise(parseRecipeDocument(document));
    expect(config.recipe.name).toBe(preset.config.recipe.name);
    const layers = preset.config.recipe.layers?.map((layer) =>
      'src' in layer && layer.src ? { ...layer, src: preset.files[layer.src] } : layer,
    );
    expect(config.recipe.layers).toMatchObject(layers ?? []);
    // The glass example uses a dedicated SVG background that includes a radial glow.
    if (id === 'minimal') {
      expect(config.recipe.background).toEqual(preset.config.recipe.background);
    }
  });
});
