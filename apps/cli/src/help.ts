import type { CommandSnapshot } from 'crustjs';
import { buildCommandDocumentation, formatDescription } from 'crustjs/tooling';

const Indent = '  ';
const ColumnGap = 3;

/** Renders `--help` text for `command` from Crust's documentation model. */
export function renderHelp(command: CommandSnapshot, path: ReadonlyArray<string>) {
  const doc = buildCommandDocumentation(command, path);
  const flags = doc.flags.filter((flag) => !flag.inherited);
  const globals = doc.flags.filter((flag) => flag.inherited);
  const sections = [
    doc.description,
    `Usage: ${doc.usage}`,
    renderRows(
      'Commands',
      doc.children.map((child) => [child.name, child.description ?? '']),
    ),
    renderRows(
      'Arguments',
      doc.args.map((arg) => [arg.token, formatDescription(arg)]),
    ),
    renderRows(
      'Options',
      flags.map((flag) => [formatSpellings(flag), formatDescription(flag)]),
    ),
    renderRows(
      'Global options',
      globals.map((flag) => [formatSpellings(flag), flag.description ?? '']),
    ),
    renderRows(
      'Examples',
      doc.examples.map((example) => [example, '']),
    ),
  ];
  return `${sections.filter((section) => section !== undefined && section !== '').join('\n\n')}\n`;
}

function formatSpellings(flag: { readonly spellings: ReadonlyArray<string>; readonly valueName?: string | undefined }) {
  const spellings = flag.spellings.filter((spelling) => !spelling.startsWith('--no-')).join(', ');
  return flag.valueName ? `${spellings} <${flag.valueName}>` : spellings;
}

function renderRows(title: string, rows: ReadonlyArray<readonly [string, string]>) {
  if (rows.length === 0) {
    return undefined;
  }
  const width = Math.max(...rows.map(([term]) => term.length)) + ColumnGap;
  const lines = rows.map(([term, description]) => `${Indent}${term.padEnd(width)}${description}`.trimEnd());
  return [`${title}:`, ...lines].join('\n');
}
