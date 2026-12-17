import { existsSync } from 'node:fs';
import path from 'node:path';

import { confirm, text } from '@clack/prompts';
import { defineCommand } from 'crustjs';
import { RecipeFileName, initIconProject } from '@icon-studio/core';

import { JsonFlag } from '#flags';
import { createReporter } from '#output';
import { answer, requireTerminal } from '#prompts';

const DefaultDirectory = 'branding';

export const InitCommand = defineCommand(
  'init',
  {
    description: 'Create a starter icon project',
    examples: ['icon-studio init', 'icon-studio init branding --name "My App"', 'icon-studio init --interactive'],
  },
  (cmd) =>
    cmd
      .args({ name: 'directory', type: 'string', description: 'Project directory', default: DefaultDirectory })
      .flags({
        name: { type: 'string', valueName: 'name', description: 'Icon name in the recipe' },
        force: { type: 'boolean', description: 'Overwrite existing project files' },
        interactive: { type: 'boolean', short: 'i', description: 'Ask for the directory, name, and overwrite' },
        ...JsonFlag,
      })
      .action(async ({ args, flags, ...io }) => {
        const reporter = createReporter(io, 'init', flags.json === true);
        const options = flags.interactive
          ? await promptOptions(reporter.isTerminal, { directory: args.directory, name: flags.name })
          : { directory: args.directory, name: flags.name, force: flags.force === true };
        const result = await reporter.run(
          'Creating project',
          initIconProject({
            directory: options.directory,
            force: options.force,
            ...(options.name !== undefined && { name: options.name }),
          }),
        );
        reporter.done(
          { directory: result.directory, recipePath: result.recipePath, files: result.files },
          {
            title: `Created ${result.directory}`,
            lines: [...result.files.map((file) => `  ${file}`), `Next: icon-studio validate ${result.recipePath}`],
          },
        );
      }),
);

async function promptOptions(isTerminal: boolean, defaults: { directory: string; name: string | undefined }) {
  requireTerminal(isTerminal);
  const directory = answer(
    await text({ message: 'Project directory', initialValue: defaults.directory, defaultValue: DefaultDirectory }),
  );
  const name = answer(
    await text({
      message: 'Icon name',
      placeholder: 'Leave empty to use the directory name',
      initialValue: defaults.name,
    }),
  );
  const hasProject = existsSync(path.join(directory, RecipeFileName));
  const force =
    hasProject && answer(await confirm({ message: `Overwrite the project in ${directory}?`, initialValue: false }));
  return { directory, name: name === '' ? undefined : name, force };
}
