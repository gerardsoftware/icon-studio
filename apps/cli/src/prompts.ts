import { cancel } from '@clack/prompts';

import { CommandFailure, usageError } from './output.ts';

/** Fails with a usage error unless prompts can reach a person. */
export function requireTerminal(isTerminal: boolean) {
  if (!isTerminal) {
    throw usageError('--interactive needs a terminal and cannot be combined with --json');
  }
}

/** Unwraps a prompt answer, or stops the command if the user cancelled. */
export function answer<T>(value: T): Exclude<T, symbol> {
  if (isAnswer(value)) {
    return value;
  }
  cancel('Cancelled');
  throw new CommandFailure({ tag: 'CancelledError', code: 'cancelled', message: 'Cancelled by the user' });
}

/** Clack resolves a cancelled prompt to a symbol and every answer to a plain value. */
function isAnswer<T>(value: T): value is Exclude<T, symbol> {
  return typeof value !== 'symbol';
}
