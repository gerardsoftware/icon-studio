// Undo history for the studio reducer, run by OpenPencil's `UndoManager`.
//
// The studio state keeps history as plain snapshots: `past` (oldest first), `future` (next first) and the merge key
// of the open edit. Each operation loads a new manager from them, lets the manager record, coalesce, trim, undo or
// redo, and reads its stacks back. A manager kept between calls would be mutated twice when React replays a reducer,
// and would become a second history beside the state.

import { UndoManager } from '@open-pencil/scene-graph/undo';
import type { UndoEntry } from '@open-pencil/scene-graph/undo';

export interface History<S> {
  /** The documents that undo restores, oldest first. */
  readonly past: ReadonlyArray<S>;
  /** The documents that redo restores, the next one first. */
  readonly future: ReadonlyArray<S>;
  /** The merge key of the last recorded edit: an edit with the same key joins its step. */
  readonly lastEdit: string | null;
}

/** One step: the document before an edit and the document after it. */
interface Change<S> {
  readonly before: S;
  readonly after: S;
}

const Label = 'Edit';

export function emptyHistory<S>(): History<S> {
  return { past: [], future: [], lastEdit: null };
}

/** Records the edit from `before` to `after`. If `key` matches the open edit's key, the edit joins that step. */
export function recordHistory<S>(history: History<S>, before: S, after: S, key: string | null, limit: number) {
  const session = openHistory(history, before, limit);
  const entry: UndoEntry<Change<S>> = createStep(before, after);
  if (key !== null) {
    entry.coalesceKey = key;
  }
  session.manager.push(entry);
  return closeHistory(session.manager);
}

/** Moves one step back. Returns `null` if there is nothing to undo. */
export function undoHistory<S>(history: History<S>, current: S, limit: number) {
  const session = openHistory(history, current, limit);
  return session.manager.undo() === null ? null : { document: session.document(), ...closeHistory(session.manager) };
}

/** Moves one step forward. Returns `null` if there is nothing to redo. */
export function redoHistory<S>(history: History<S>, current: S, limit: number) {
  const session = openHistory(history, current, limit);
  return session.manager.redo() === null ? null : { document: session.document(), ...closeHistory(session.manager) };
}

function openHistory<S>({ past, future, lastEdit }: History<S>, current: S, limit: number) {
  let document = current;
  const manager = new UndoManager<Change<S>>({
    limit,
    apply: (change, side) => {
      document = change[side];
    },
    // A coalesced run restores the document from before its first edit, and redoes to the one after its last.
    merge: (previous, next) => ({ before: previous.before, after: next.after }),
  });
  // Each document in the line `past, current, future` is one step from the next.
  const backward = [...past, current];
  const undo = past.map((before, index) => createStep(before, backward[index + 1] ?? current, `past-${index}`));
  const forward = [current, ...future];
  const redo = future
    .map((after, index) => createStep(forward[index] ?? current, after, `future-${index}`))
    .toReversed();
  const top = undo.at(-1);
  if (top && lastEdit !== null) {
    undo[undo.length - 1] = { ...top, coalesceKey: lastEdit };
  }
  manager.load({ undo, redo });
  return { manager, document: () => document };
}

function closeHistory<S>(manager: UndoManager<Change<S>>): History<S> {
  const { undo, redo } = manager.stacks;
  return {
    past: undo.map((step) => firstChange(step).before),
    future: redo.toReversed().map((step) => lastChange(step).after),
    lastEdit: undo.at(-1)?.coalesceKey ?? null,
  };
}

// History lives only for this reducer call. Local IDs avoid generating fresh random IDs
// for every previous step on each slider input.
function createStep<S>(before: S, after: S, id = 'current'): UndoEntry<Change<S>> {
  return { id, label: Label, changes: [{ before, after }] };
}

function firstChange<S>(step: UndoEntry<Change<S>>): Change<S> {
  const change = step.changes[0];
  if (!change) {
    throw new Error('An undo step has no changes');
  }
  return change;
}

function lastChange<S>(step: UndoEntry<Change<S>>): Change<S> {
  const change = step.changes.at(-1);
  if (!change) {
    throw new Error('An undo step has no changes');
  }
  return change;
}
