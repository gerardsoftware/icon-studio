import { defineCommand } from 'crustjs';
import { validateIcon } from '@icon-studio/core';

import { JsonFlag } from '#flags';
import { createReporter } from '#output';

export const ValidateCommand = defineCommand(
  'validate',
  { description: 'Check a recipe and its SVG assets', examples: ['icon-studio validate branding/icon.json --json'] },
  (cmd) =>
    cmd
      .args({ name: 'recipe', type: 'string', required: true, description: 'Path to the recipe (icon.json)' })
      .flags(JsonFlag)
      .action(async ({ args, flags, ...io }) => {
        const reporter = createReporter(io, 'validate', flags.json === true);
        const report = await reporter.run('Validating recipe', validateIcon({ recipePath: args.recipe }));
        const enabled = report.targets.filter((target) => target.enabled).map((target) => target.target);
        reporter.done(
          { report },
          {
            title: `${report.iconName ?? 'Icon'} is valid`,
            lines: [
              `Layers: ${report.layers.map((layer) => layer.name ?? layer.path).join(', ')}`,
              ...(enabled.length ? [`Targets: ${enabled.join(', ')}`] : []),
              ...(report.exports.length ? [`Exports: ${report.exports.join(', ')}`] : []),
              ...(enabled.includes('web')
                ? [`Favicon: ${report.favicon.source}${report.favicon.vector ? ' (vector)' : ''}`]
                : []),
              ...(enabled.includes('android')
                ? [
                    `Android themed: ${report.monochrome.enabled ? (report.monochrome.ready ? 'ready' : 'unavailable') : 'off'}`,
                  ]
                : []),
            ],
            warnings: report.warnings,
          },
        );
      }),
);
