import cliPackage from '../package.json' with { type: 'json' };
import { Crust, defineExtension } from 'crustjs';

import { BuildCommand } from './commands/build.ts';
import { DoctorCommand } from './commands/doctor.ts';
import { InitCommand } from './commands/init.ts';
import { PreviewCommand } from './commands/preview.ts';
import { ValidateCommand } from './commands/validate.ts';
import { renderHelp } from './help.ts';
import { renderFailure } from './output.ts';

export const Version = cliPackage.version;

/** `--help`, `--version`, help for a bare `icon-studio`, and error rendering for every command. */
const CliExtension = defineExtension('icon-studio-cli')
  .flags({
    help: { type: 'boolean', short: 'h', description: 'Show help' },
    version: { type: 'boolean', short: 'v', description: 'Show the version' },
  })
  .handle('help', (ctx) => ctx.stdout.write(renderHelp(ctx.command, ctx.commandPath)), { eager: true })
  .handle('version', (ctx) => ctx.stdout(Version), { eager: true })
  .noAction((ctx) => ctx.stdout.write(renderHelp(ctx.command, ctx.commandPath)))
  .onError((error, ctx) => () => {
    // Routing and argv-syntax failures arrive without parsed flags, so read `--json` from argv.
    const command = ctx.commandPath.slice(1).join(' ') || ctx.commandPath[0];
    renderFailure(ctx, command, ctx.argv.includes('--json'), error);
  });

/** Creates the `icon-studio` command-line application. */
export function createApp() {
  return new Crust('icon-studio', {
    description: 'Compose Liquid Glass app icons for every platform',
    version: Version,
  })
    .extend(CliExtension)
    .add(InitCommand, ValidateCommand, PreviewCommand, BuildCommand, DoctorCommand);
}
