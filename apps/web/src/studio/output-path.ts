import { DefaultDirectories, DefaultOutputRoot, IconOutputSchema, outputDirectories } from '@icon-studio/core/browser';
import type { TargetName } from '@icon-studio/core/browser';
import { Schema } from 'effect';

const validDirectories = Schema.is(IconOutputSchema.fields.targets);
export type OutputLocation = TargetName | 'root';

/** An empty string resets the override. Undefined means the draft cannot be saved. */
export function normalizeOutputPath(target: OutputLocation, draft: string) {
  const path = draft.trim();
  if (!path) {
    return '';
  }
  // Local builds resolve the root on disk. Only the folders inside it must be portable ZIP paths.
  if (target === 'root') {
    if (path.includes('\0')) {
      return undefined;
    }
    return path === DefaultOutputRoot ? '' : path;
  }
  if (!validDirectories({ [target]: path })) {
    return undefined;
  }
  const directory = outputDirectories({ [target]: path })[target] || '.';
  return directory === DefaultDirectories[target] ? '' : directory;
}
