#!/usr/bin/env node
import cliPackage from '../package.json' with { type: 'json' };

// Let installers check the package version even when native rendering dependencies are unavailable.
// Crust still handles every invocation that needs command or flag parsing.
if (process.argv.length === 3 && (process.argv[2] === '--version' || process.argv[2] === '-v')) {
  process.stdout.write(`${cliPackage.version}\n`);
} else {
  const { createApp } = await import('./cli.ts');
  process.exitCode = await createApp().execute();
}
