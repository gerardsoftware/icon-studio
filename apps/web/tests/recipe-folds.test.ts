import { describe, expect, it } from 'vite-plus/test';

import { recipeLines, toggleRecipeBlock, visibleRecipeLines } from '#studio/recipe-folds';

const sample = {
  layers: [{ name: 'Logo', effects: { glass: true } }, { name: 'Shadow' }],
  targets: { web: {}, pwa: {} },
};

function outline(value: unknown) {
  return recipeLines(JSON.stringify(value, null, 2) + '\n');
}

const recipe = outline(sample);
function at(index: number) {
  const block = recipe.blocks.get(index);
  if (!block) {
    throw new Error('Expected a foldable block at ' + index);
  }
  return block;
}

describe('Recipe JSON folding', () => {
  it('keeps original line numbers and nested folds when reopening a parent', () => {
    const effects = toggleRecipeBlock(recipe.blocks, new Set(), at(2), false);
    const collapsed = toggleRecipeBlock(recipe.blocks, effects, at(1), false);
    expect(visibleRecipeLines(recipe, collapsed)).toEqual([0, 1, 12, 13, 14, 15, 16]);
    const restored = toggleRecipeBlock(recipe.blocks, collapsed, at(1), false);
    expect(visibleRecipeLines(recipe, restored)).toEqual([0, 1, 2, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(at(1)).toMatchObject({ label: 'layers', count: 2, end: 11 });
  });

  it('toggles only the chosen depth and follows properties across schema and line changes', () => {
    const folded = toggleRecipeBlock(recipe.blocks, new Set(), at(1), true);
    const shifted = outline({ $schema: './icon.schema.json', ...sample });
    expect(visibleRecipeLines(shifted, folded)).toEqual([0, 1, 2, 13, 17]);
    expect(toggleRecipeBlock(recipe.blocks, folded, at(12), true).size).toBe(0);
  });

  it('ignores empty containers and delimiters inside SVGs, strings and property names', () => {
    const { blocks } = outline({ 'a"/b': { svg: '<svg>\n}{[]</svg>', text: '[', empty: [], web: {} } });
    expect(blocks.size).toBe(2);
    expect(blocks.get(1)).toMatchObject({ label: 'a"/b', count: 4, end: 6 });
  });
});
