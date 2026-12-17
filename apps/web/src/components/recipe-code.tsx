import { lazy, Suspense, useMemo, useState } from 'react';
import { CheckCircleIcon, ChevronRightIcon, GitCompareIcon } from 'lucide-react';

import { recipeLines, toggleRecipeBlock, visibleRecipeLines } from '#studio/recipe-folds';
import type { RecipeBlock } from '#studio/recipe-folds';
import { useTheme } from '#studio/theme';

export function useRecipeFolds(text: string) {
  const recipe = useMemo(() => recipeLines(text), [text]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const blocks = [...recipe.blocks.values()];
  return {
    recipe,
    folded,
    hasFolds: blocks.some((block) => folded.has(block.path)),
    canCollapse: blocks.some((block) => block.depth > 0 && !folded.has(block.path)),
    collapseAll: () => setFolded(new Set(blocks.flatMap((block) => (block.depth > 0 ? [block.path] : [])))),
    expandAll: () => setFolded(new Set()),
    toggle: (block: RecipeBlock, sameDepth: boolean) =>
      setFolded((previous) => toggleRecipeBlock(recipe.blocks, previous, block, sameDepth)),
  };
}

type FoldState = ReturnType<typeof useRecipeFolds>;

// Highlight once per document and theme. Folding only changes which original rows are rendered.
const CodeFile = lazy(async () => {
  const { getSharedHighlighter, DEFAULT_THEMES } = await import('@pierre/diffs');
  const highlighter = await getSharedHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ['json'] });
  function FoldableJson({ text, folds }: { text: string; folds: FoldState }) {
    const { mode } = useTheme();
    const { recipe, folded, toggle } = folds;
    const tokens = useMemo(
      () =>
        highlighter.codeToTokens(text, {
          lang: 'json',
          theme: DEFAULT_THEMES[mode],
          tokenizeMaxLineLength: 1000,
        }).tokens,
      [text, mode],
    );
    return (
      <div className="w-max min-w-full py-3 font-mono text-[13px] leading-[22px]">
        {visibleRecipeLines(recipe, folded).map((index) => {
          const block = recipe.blocks.get(index);
          const collapsed = block && folded.has(block.path);
          const action = collapsed ? 'Expand' : 'Collapse';
          return (
            <div key={index} className="group/line flex hover:bg-muted/50">
              <div className="sticky left-0 flex shrink-0 items-center gap-1 bg-background pl-3 pr-1 text-muted-foreground select-none group-hover/line:bg-muted">
                <span
                  aria-hidden="true"
                  style={{ width: Math.max(3, String(recipe.lines.length).length) + 'ch' }}
                  className="text-right text-xs"
                >
                  {index + 1}
                </span>
                {block ? (
                  <button
                    type="button"
                    aria-label={action + ' ' + block.label + ', Line ' + (index + 1)}
                    aria-expanded={!collapsed}
                    title={action + ' · Shift-click for All at This Level'}
                    className="grid size-5 cursor-pointer place-items-center rounded-sm hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                    onClick={(event) => toggle(block, event.shiftKey)}
                  >
                    <ChevronRightIcon
                      aria-hidden="true"
                      className={collapsed ? 'size-3.5 text-link' : 'size-3.5 rotate-90'}
                    />
                  </button>
                ) : (
                  <span className="w-5" />
                )}
              </div>
              <code className="pr-5 whitespace-pre">
                {tokens[index]?.map((token) => (
                  <span key={token.offset} style={{ color: token.color }}>
                    {token.content}
                  </span>
                )) ?? recipe.lines[index]}
                {block && collapsed && (
                  <>
                    <button
                      type="button"
                      aria-label={'Expand ' + block.label + ' Contents'}
                      title={block.count + (block.count === 1 ? ' entry' : ' entries')}
                      className="mx-1 inline-flex h-4 cursor-pointer items-center rounded bg-muted px-1.5 text-xs text-muted-foreground hover:bg-primary/10 hover:text-link focus-visible:outline-2 focus-visible:outline-primary"
                      onClick={(event) => toggle(block, event.shiftKey)}
                    >
                      …
                    </button>
                    <span className="text-muted-foreground">{recipe.lines[block.end]?.trimStart()}</span>
                  </>
                )}
              </code>
            </div>
          );
        })}
      </div>
    );
  }
  return { default: FoldableJson };
});
const CodeDiff = lazy(async () => ({ default: (await import('@pierre/diffs/react')).MultiFileDiff }));
const codeStyle =
  'block [--diffs-bg:var(--background)] [--diffs-font-family:var(--font-mono)] [--diffs-font-size:0.8125rem]';

const file = (contents: string) => ({ name: 'icon.json', contents, lang: 'json' as const });

export function RecipeCode({
  folds,
  text,
  diff,
  comparison,
}: {
  readonly text: string;
  readonly folds: FoldState;
  readonly diff: boolean;
  readonly comparison?: { before: string; after: string };
}) {
  const { mode } = useTheme();
  const options = { disableFileHeader: true, overflow: 'scroll' as const, themeType: mode };
  if (diff && (!comparison || comparison.before === comparison.after)) {
    const Icon = comparison ? CheckCircleIcon : GitCompareIcon;
    return (
      <div
        role="status"
        className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center text-muted-foreground"
      >
        <Icon aria-hidden="true" className="size-6" />
        <p className="text-sm font-medium text-foreground">{comparison ? 'No Recipe Changes' : 'No Saved Version'}</p>
        <p className="text-xs">
          {comparison ? 'Your recipe matches the last save.' : 'Save this project to compare future edits.'}
        </p>
      </div>
    );
  }
  return (
    <section aria-label={diff ? 'Recipe Changes' : 'Recipe JSON'} className="min-h-0 min-w-0 flex-1 overflow-auto">
      <Suspense fallback={<p className="p-4 text-xs text-muted-foreground">Loading recipe…</p>}>
        {comparison ? (
          <>
            <p className="border-b bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
              Last Save → Current Recipe · Embedded Artwork
            </p>
            <CodeDiff
              oldFile={file(comparison.before)}
              newFile={file(comparison.after)}
              options={{ ...options, diffStyle: 'unified', lineDiffType: 'none' }}
              className={codeStyle}
            />
          </>
        ) : (
          <CodeFile text={text} folds={folds} />
        )}
      </Suspense>
    </section>
  );
}
