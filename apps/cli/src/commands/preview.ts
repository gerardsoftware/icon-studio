import { defineCommand } from 'crustjs';
import { AllTargets, EnclosurePolicies, previewIcon } from '@icon-studio/core';

import { JsonFlag } from '#flags';
import { createReporter } from '#output';

export const PreviewCommand = defineCommand(
  'preview',
  {
    description: 'Render a PNG preview or a contact sheet of sizes and platform masks',
    examples: [
      'icon-studio preview branding/icon.json',
      'icon-studio preview branding/icon.json --variant ink',
      'icon-studio preview branding/icon.json --contact-sheet --out sheet.png',
    ],
  },
  (cmd) =>
    cmd
      .args({ name: 'recipe', type: 'string', required: true, description: 'Path to the recipe (icon.json)' })
      .flags({
        out: { type: 'string', valueName: 'file', default: 'preview.png', description: 'Output PNG path' },
        size: { type: 'integer', valueName: 'px', default: 1024, description: 'Image size in pixels' },
        variant: { type: 'string', valueName: 'id', description: 'Preview a named color variant or default' },
        enclosure: { type: 'string', choices: EnclosurePolicies, description: 'Mask around the icon' },
        target: { type: 'string', choices: AllTargets, description: 'Apply this target’s overrides' },
        'contact-sheet': {
          type: 'boolean',
          description: 'Render real sizes on light/dark panels and platform masks into one sheet',
        },
        ...JsonFlag,
      })
      .action(async ({ args, flags, ...io }) => {
        const reporter = createReporter(io, 'preview', flags.json === true);
        const result = await reporter.run(
          'Rendering preview',
          previewIcon({
            recipePath: args.recipe,
            outPath: flags.out,
            size: flags.size,
            contactSheet: flags['contact-sheet'] === true,
            ...(flags.variant !== undefined && { variant: flags.variant }),
            ...(flags.enclosure !== undefined && { enclosure: flags.enclosure }),
            ...(flags.target !== undefined && { target: flags.target }),
          }),
        );
        reporter.done(
          { outPath: result.outPath, width: result.width, height: result.height, warnings: result.warnings },
          { title: `Wrote ${result.outPath} (${result.width}×${result.height})`, warnings: result.warnings },
        );
      }),
);
