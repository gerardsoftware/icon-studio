export interface RecipeBlock {
  readonly path: string;
  readonly label: string;
  readonly depth: number;
  readonly start: number;
  end: number;
  count: number;
}

/** The recipe writer uses JSON.stringify with one entry per line. Quoted values always end in a quote or comma. */
export function recipeLines(text: string) {
  const lines = text.trimEnd().split('\n');
  const blocks = new Map<number, RecipeBlock>();
  const parents: Array<RecipeBlock> = [];
  for (const [index, line] of lines.entries()) {
    const content = line.trimStart();
    if (content.startsWith('}') || content.startsWith(']')) {
      const parent = parents.pop();
      if (parent) {
        parent.end = index;
      }
      continue;
    }
    const parent = parents.at(-1);
    if (parent) {
      parent.count++;
    }
    if (!content.endsWith('{') && !content.endsWith('[')) {
      continue;
    }
    const property = content.startsWith('"') ? content.slice(0, content.lastIndexOf('"') + 1) : undefined;
    const block: RecipeBlock = {
      path: parent ? parent.path + '/' + (property ?? parent.count) : '',
      label: property ? String(JSON.parse(property)) : parent ? 'Item ' + parent.count : 'Recipe',
      depth: parents.length,
      start: index,
      end: index,
      count: 0,
    };
    blocks.set(index, block);
    parents.push(block);
  }
  return { lines, blocks };
}

export function toggleRecipeBlock(
  blocks: ReadonlyMap<number, RecipeBlock>,
  folded: ReadonlySet<string>,
  block: RecipeBlock,
  sameDepth: boolean,
) {
  const next = new Set(folded);
  const collapse = !folded.has(block.path);
  for (const entry of sameDepth ? blocks.values() : [block]) {
    if (entry.depth === block.depth) {
      if (collapse) {
        next.add(entry.path);
      } else {
        next.delete(entry.path);
      }
    }
  }
  return next;
}

export function visibleRecipeLines(recipe: ReturnType<typeof recipeLines>, folded: ReadonlySet<string>) {
  const visible: Array<number> = [];
  for (let index = 0; index < recipe.lines.length; index++) {
    visible.push(index);
    const block = recipe.blocks.get(index);
    if (block && folded.has(block.path)) {
      index = block.end;
    }
  }
  return visible;
}
