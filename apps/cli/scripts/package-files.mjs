import { constants, copyFileSync, existsSync, globSync, mkdirSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

// npm and pnpm pack only files inside apps/cli. Stage the workspace sources during packing.
process.chdir(join(import.meta.dirname, '..'));
const root = '../..';
const files = [
  'README.md',
  'THIRD_PARTY_NOTICES.md',
  'docs/icon.schema.json',
  'skills/icon-studio/SKILL.md',
  ...globSync(['docs/*.md', 'examples/*/{icon.json,README.md}'], { cwd: root }),
];

if (process.argv.includes('--clean')) {
  const directories = new Set();
  for (const file of files) {
    if (!readFileSync(file).equals(readFileSync(join(root, file)))) {
      throw new Error(`Refusing to remove changed package file: ${file}`);
    }
    unlinkSync(file);
    for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) {
      directories.add(dir);
    }
  }
  for (const dir of [...directories].sort((a, b) => b.length - a.length)) {
    rmdirSync(dir);
  }
} else {
  if (!existsSync('dist/bin.js') || !existsSync('dist/index.js')) {
    throw new Error('Run pnpm build from the workspace root before packing icon-studio.');
  }
  for (const file of files) {
    if (!existsSync(join(root, file)) || existsSync(file)) {
      throw new Error(`Cannot stage ${file}. Check for missing sources or existing copies in apps/cli.`);
    }
  }
  for (const file of files) {
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(join(root, file), file, constants.COPYFILE_EXCL);
  }
}
