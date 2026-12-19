import { describe, expect, it } from 'vite-plus/test';

import { getPreset } from '#presets/presets';
import { emptyHistory, recordHistory, redoHistory, undoHistory } from '#studio/history';
import type { History } from '#studio/history';
import { MaxHistory, canUndo, clearHistory, createStudioState, getLayers, studioReducer } from '#studio/state';
import type { StudioAction, StudioState } from '#studio/state';

const LayeredPreset = getPreset('glass-layers');
if (!LayeredPreset) {
  throw new Error('Expected the Glass Layers preset');
}
const Initial = createStudioState(LayeredPreset);

function apply(state: StudioState, ...actions: ReadonlyArray<StudioAction>) {
  return actions.reduce(studioReducer, state);
}

/** Records documents `1..count` after document `0`, each one a separate step. */
function line(count: number, limit = 10) {
  let history: History<number> = emptyHistory();
  for (let document = 1; document <= count; document++) {
    history = recordHistory(history, document - 1, document, null, limit);
  }
  return history;
}

describe('studio history', () => {
  it('walks back and forth through the recorded documents', () => {
    const history = line(3);
    expect(history).toEqual({ past: [0, 1, 2], future: [], lastEdit: null });

    const undone = undoHistory(history, 3, 10);
    expect(undone).toEqual({ document: 2, past: [0, 1], future: [3], lastEdit: null });
    const twice = undone && undoHistory(undone, undone.document, 10);
    expect(twice).toEqual({ document: 1, past: [0], future: [2, 3], lastEdit: null });
    const redone = twice && redoHistory(twice, twice.document, 10);
    expect(redone).toEqual({ document: 2, past: [0, 1], future: [3], lastEdit: null });
  });

  it('returns null at either end of the history', () => {
    expect(undoHistory(emptyHistory<number>(), 0, 10)).toBeNull();
    expect(redoHistory(line(2), 2, 10)).toBeNull();
  });

  it('joins edits with the open key into one step and starts a new step for another key', () => {
    let history: History<number> = emptyHistory();
    history = recordHistory(history, 0, 1, 'slider', 10);
    history = recordHistory(history, 1, 2, 'slider', 10);
    expect(history).toEqual({ past: [0], future: [], lastEdit: 'slider' });

    history = recordHistory(history, 2, 3, 'name', 10);
    expect(history).toEqual({ past: [0, 2], future: [], lastEdit: 'name' });
    history = recordHistory({ ...history, lastEdit: null }, 3, 4, 'name', 10);
    expect(history.past).toEqual([0, 2, 3]);
  });

  it('drops the redo steps and the oldest steps past the limit', () => {
    const undone = undoHistory(line(3), 3, 10);
    expect(undone && recordHistory(undone, undone.document, 9, null, 10)).toEqual({
      past: [0, 1, 2],
      future: [],
      lastEdit: null,
    });
    expect(line(5, 3).past).toEqual([2, 3, 4]);
  });

  it('leaves its input unchanged, so a replayed call gives the same result', () => {
    const history = line(3);
    const copy = structuredClone(history);
    const first = undoHistory(history, 3, 10);
    expect(undoHistory(history, 3, 10)).toEqual(first);
    expect(recordHistory(history, 3, 4, 'key', 10)).toEqual(recordHistory(history, 3, 4, 'key', 10));
    expect(history).toEqual(copy);
  });
});

describe('studioReducer history', () => {
  it('redoes to the document as it was when undone, including a selection made after the edit', () => {
    const hidden = apply(Initial, { type: 'toggle-layer-visibility', index: 1 }, { type: 'select-layer', index: 1 });
    const undone = apply(hidden, { type: 'undo' });
    const redone = apply(undone, { type: 'redo' });

    expect(undone.config).toBe(Initial.config);
    expect(redone.selected).toBe(1);
    expect(redone.config).toBe(hidden.config);
    expect(redone.past).toEqual(hidden.past);
  });

  it('starts a new step after a selection change between edits to the same field', () => {
    const state = apply(
      Initial,
      { type: 'update-layer', index: 0, patch: { opacity: 10 } },
      { type: 'select-layer', index: 1 },
      { type: 'update-layer', index: 0, patch: { opacity: 20 } },
    );

    expect(state.past).toHaveLength(2);
    expect(getLayers(apply(state, { type: 'undo' }))[0]?.opacity).toBe(10);
  });

  it('keeps the coalesced step whole when the history is full', () => {
    const toggles = Array.from({ length: MaxHistory }, (): StudioAction => ({
      type: 'toggle-layer-visibility',
      index: 1,
    }));
    const full = apply(Initial, ...toggles);
    const dragged = apply(
      full,
      { type: 'update-layer', index: 0, patch: { opacity: 10 } },
      { type: 'update-layer', index: 0, patch: { opacity: 20 } },
    );

    expect(dragged.past).toHaveLength(MaxHistory);
    expect(dragged.past.at(-1)?.config).toBe(full.config);
    expect(apply(dragged, { type: 'undo' }).config).toBe(full.config);
  });

  it('gives the same state when React replays an action', () => {
    const edited = apply(Initial, { type: 'rename', name: 'A' }, { type: 'toggle-layer-visibility', index: 1 });
    const past = [...edited.past];
    for (const action of [{ type: 'undo' }, { type: 'rename', name: 'B' }] satisfies ReadonlyArray<StudioAction>) {
      expect(studioReducer(edited, action)).toEqual(studioReducer(edited, action));
    }
    expect(edited.past).toEqual(past);
  });

  it('clears the history at a document boundary and keeps the document', () => {
    const edited = apply(Initial, { type: 'rename', name: 'A' }, { type: 'rename', name: 'Ab' }, { type: 'undo' });
    const cleared = clearHistory(edited);

    expect(cleared).toMatchObject({ past: [], future: [], lastEdit: null, config: edited.config });
    expect(canUndo(cleared)).toBe(false);
    expect(apply(cleared, { type: 'redo' })).toBe(cleared);
  });
});
