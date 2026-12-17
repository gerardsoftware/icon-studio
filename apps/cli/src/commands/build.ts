import { multiselect, text } from '@clack/prompts';
import { defineCommand } from 'crustjs';
import { AllTargets, buildDefinition } from '@icon-studio/core';
import type { TargetName } from '@icon-studio/core';

import { JsonFlag } from '#flags';
import { createReporter } from '#output';
import { answer, requireTerminal } from '#prompts';

export const BuildCommand = defineCommand(
  'build',
  {
    description: 'Render and package icons for each platform',
    examples: [
      'icon-studio build branding/icon.json',
      'icon-studio build branding/icon.json --targets web,pwa,android --json',
    ],
  },
  (cmd) =>
    cmd
      .args({ name: 'recipe', type: 'string', required: true, description: 'Path to the recipe (icon.json)' })
      .flags({
        out: {
          type: 'string',
          aliases: ['out-dir'],
          valueName: 'dir',
          description: 'Override the recipe output root with a path relative to the working directory',
        },
        manifest: {
          type: 'boolean',
          negatable: true,
          description: 'Write build-manifest.json alongside the platform files',
        },
        targets: {
          type: 'string',
          multiple: true,
          delimiter: ',',
          choices: AllTargets,
          valueName: 'list',
          description: `Comma-separated targets (default: ${AllTargets.join(',')})`,
        },
        interactive: { type: 'boolean', short: 'i', description: 'Choose targets and the output directory' },
        ...JsonFlag,
      })
      .action(async ({ args, flags, ...io }) => {
        const reporter = createReporter(io, 'build', flags.json === true);
        const options = flags.interactive
          ? await promptOptions(reporter.isTerminal, flags.out)
          : { outDir: flags.out, targets: flags.targets };
        const result = await reporter.run(
          'Building icons',
          buildDefinition(
            { recipe: args.recipe },
            {
              ...(options.outDir !== undefined && { dir: options.outDir }),
              ...(flags.manifest !== undefined && { manifest: flags.manifest }),
              ...(options.targets?.length && { only: options.targets }),
            },
          ),
        );
        reporter.done(
          {
            outDir: result.outDir,
            manifestPath: result.manifestPath,
            files: result.files,
            integration: result.manifest.integration,
            warnings: result.warnings,
          },
          {
            title: `Built ${result.files.length} files into ${result.outDir}`,
            lines: [
              ...(result.manifestPath ? [`Manifest: ${result.manifestPath}`] : []),
              ...result.manifest.integration.map((note) => `- ${note}`),
            ],
            warnings: result.warnings,
          },
        );
      }),
);

async function promptOptions(isTerminal: boolean, outDir?: string) {
  requireTerminal(isTerminal);
  const targets = answer(
    await multiselect<TargetName>({
      message: 'Targets',
      options: AllTargets.map((target) => ({ value: target, label: target })),
      initialValues: [...AllTargets],
      required: true,
    }),
  );
  const out = answer(
    await text({
      message: 'Output directory override',
      initialValue: outDir,
      placeholder: 'Leave blank to use the recipe',
    }),
  );
  return { outDir: out.trim() || undefined, targets };
}
