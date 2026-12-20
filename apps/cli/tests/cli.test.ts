import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { defineIcon } from 'icon-studio';
import type { IconDefinition } from 'icon-studio';
import { decodePng, readPngSize } from '@icon-studio/core';
import { Schema } from 'effect';
import { afterEach, describe, expect, it } from 'vite-plus/test';

import { createApp } from '#cli';

const Slow = 60_000;
const RepoRoot = path.resolve(import.meta.dirname, '../../..');
const Examples = path.join(RepoRoot, 'examples');
const BinPath = path.join(RepoRoot, 'apps/cli/dist/bin.js');

interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const TempDirs: Array<string> = [];

afterEach(async () => {
  await Promise.all(TempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'icon-studio-cli-'));
  TempDirs.push(dir);
  return dir;
}

const TestSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>';

async function linkedRecipePath() {
  const dir = await makeTempDir();
  await writeFile(path.join(dir, 'symbol.svg'), TestSvg);
  return path.join(dir, 'icon.json');
}

/** Copy only the recipe so validation catches any dependency on sibling artwork. */
async function copyExample(name: string) {
  const dir = await makeTempDir();
  await copyFile(path.join(Examples, name, 'icon.json'), path.join(dir, 'icon.json'));
  return path.join(dir, 'icon.json');
}

/** Runs the CLI in process with captured, non-terminal output streams. */
async function run(argv: ReadonlyArray<string>): Promise<RunResult> {
  let stdout = '';
  let stderr = '';
  const decoder = new TextDecoder();
  const capture = (chunk: string | Uint8Array) => (typeof chunk === 'string' ? chunk : decoder.decode(chunk));
  const code = await createApp().execute({
    argv,
    io: {
      stdout: { write: (chunk) => (stdout += capture(chunk)) },
      stderr: { write: (chunk) => (stderr += capture(chunk)) },
    },
  });
  return { code, stdout, stderr };
}

// The `--json` contract: every command prints one object with `ok` and `command`, plus `error` on failure.
const OutputSchema = Schema.Struct({
  ok: Schema.Boolean,
  command: Schema.String,
  error: Schema.optionalKey(
    Schema.Struct({
      tag: Schema.String,
      code: Schema.String,
      issues: Schema.optionalKey(
        Schema.Array(Schema.Struct({ path: Schema.String, code: Schema.optionalKey(Schema.String) })),
      ),
    }),
  ),
  checks: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  directory: Schema.optionalKey(Schema.String),
  outPath: Schema.optionalKey(Schema.String),
  outDir: Schema.optionalKey(Schema.String),
  manifestPath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  files: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  width: Schema.optionalKey(Schema.Number),
  height: Schema.optionalKey(Schema.Number),
});

const PackageSchema = Schema.Struct({ version: Schema.String });

/** Parses stdout as exactly one JSON document, so any stray log line fails the test. */
function parseJson(result: RunResult) {
  return Schema.decodeUnknownSync(OutputSchema)(JSON.parse(result.stdout));
}

/** Lists every file under `dir` with its contents, to detect any change to a build output. */
async function snapshotTree(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  const contents = await Promise.all(
    files.map(async (file) => [path.relative(dir, file), await readFile(file)] as const),
  );
  return new Map(contents.toSorted(([a], [b]) => a.localeCompare(b)));
}

describe('CLI routing and flags', () => {
  it('uses icon-studio in command help and examples', async () => {
    const help = await run(['build', '--help']);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Usage: icon-studio build');
    expect(help.stdout).toContain('icon-studio build branding/icon.json');
  });

  it('prints the package version', async () => {
    const manifest = Schema.decodeUnknownSync(PackageSchema)(
      JSON.parse(await readFile(path.join(RepoRoot, 'apps/cli/package.json'), 'utf8')),
    );
    const result = await run(['--version']);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe(manifest.version);
  });

  it('exits 2 with a JSON usage error for an unknown command', async () => {
    const result = await run(['bogus', '--json']);
    expect(result.code).toBe(2);
    expect(parseJson(result)).toMatchObject({ ok: false, error: { tag: 'UsageError' } });
  });

  it.each([
    ['build', '--targets'],
    ['preview', '--target'],
  ])('rejects favicon as a %s target', async (command, flag) => {
    const result = await run([command, path.join(Examples, 'minimal', 'icon.json'), flag, 'favicon', '--json']);
    expect(result.code).toBe(2);
    expect(parseJson(result)).toMatchObject({ ok: false, error: { tag: 'UsageError' } });
  });

  it('rejects --interactive without a terminal', async () => {
    const result = await run(['init', '--interactive', '--json']);
    expect(result.code).toBe(2);
  });
});

describe('init and validate commands', () => {
  it('maps init success, overwrite refusal, and --force to the CLI JSON contract', async () => {
    const dir = path.join(await makeTempDir(), 'branding');

    const created = await run(['init', dir, '--name', 'Test', '--json']);
    expect(created.code).toBe(0);
    expect(parseJson(created)).toMatchObject({ ok: true, command: 'init', directory: dir });
    expect(JSON.parse(await readFile(path.join(dir, 'icon.json'), 'utf8'))).toMatchObject({
      $version: 1,
      name: 'Test',
    });

    await writeFile(path.join(dir, 'icon.json'), '{"edited":true}');
    const refused = await run(['init', dir, '--json']);
    expect(refused.code).toBe(1);
    expect(parseJson(refused)).toMatchObject({ ok: false, error: { code: 'io_error' } });

    const forced = await run(['init', dir, '--force', '--json']);
    expect(forced.code).toBe(0);
    expect(await readFile(path.join(dir, 'icon.json'), 'utf8')).not.toBe('{"edited":true}');
  });

  it.each(['minimal', 'glass-layers'])('validates the %s example as JSON', async (name) => {
    const result = await run(['validate', await copyExample(name), '--json']);
    expect(result.code).toBe(0);
    expect(parseJson(result)).toMatchObject({ ok: true, command: 'validate' });
  });

  it('rejects targets.favicon in a recipe', async () => {
    const recipePath = await copyExample('minimal');
    await writeFile(recipePath, JSON.stringify({ $version: 1, layers: [], targets: { favicon: { enabled: true } } }));
    const result = await run(['validate', recipePath, '--json']);
    expect(result.code).toBe(1);
    expect(parseJson(result).error?.issues).toContainEqual({ path: 'targets.favicon', code: 'unknown_target' });
  });

  it('exits 1 with structured issues on an invalid recipe and human-readable stderr without --json', async () => {
    const recipePath = await copyExample('minimal');
    await writeFile(
      recipePath,
      JSON.stringify({ name: 'Invalid', layers: [{ name: 'Symbol', src: 'symbol.svg', opacity: 150 }] }),
    );

    const jsonResult = await run(['validate', recipePath, '--json']);
    expect(jsonResult.code).toBe(1);
    const output = parseJson(jsonResult);
    expect(output.error).toMatchObject({ tag: 'RecipeError', code: 'invalid_recipe' });
    expect(output.error?.issues?.map((issue) => issue.path)).toContain('layers.0.opacity');

    const textResult = await run(['validate', path.join(Examples, 'missing', 'icon.json')]);
    expect(textResult.code).toBe(1);
    expect(textResult.stdout).toBe('');
    expect(textResult.stderr).toMatch(/^error: /);
  });
});

describe('doctor, preview, and build commands', () => {
  it('reports doctor checks as JSON', { timeout: Slow }, async () => {
    const result = await run(['doctor', '--json']);
    const output = parseJson(result);
    expect(Array.isArray(output.checks)).toBe(true);
    expect(output.ok).toBe(true);
    expect(result.code).toBe(0);
  });

  it(
    'writes a preview PNG of the requested size',
    async () => {
      const out = path.join(await makeTempDir(), 'preview.png');
      const result = await run([
        'preview',
        path.join(Examples, 'minimal', 'icon.json'),
        '--out',
        out,
        '--size',
        '256',
        '--json',
      ]);
      expect(result.code).toBe(0);
      expect(parseJson(result)).toMatchObject({ ok: true, outPath: out, width: 256, height: 256 });
      expect(readPngSize(await readFile(out))).toEqual({ width: 256, height: 256 });
    },
    Slow,
  );

  it('previews a named variant and reports invalid selections before replacing the PNG', async () => {
    const dir = await makeTempDir();
    const recipe = path.join(dir, 'icon.json');
    const out = path.join(dir, 'preview.png');
    await writeFile(
      recipe,
      JSON.stringify({
        $version: 1,
        background: { fill: '#E20000' },
        layers: [],
        variants: {
          blue: { name: 'Blue', background: { fill: '#0000FF' } },
          mono: { name: 'Mono', type: 'monochrome' },
        },
        targets: { web: {} },
      }),
    );
    const preview = (id: string) =>
      run(['preview', recipe, '--target', 'web', '--variant', id, '--out', out, '--size', '32', '--json']);
    expect((await preview('blue')).code).toBe(0);
    const image = await readFile(out);
    const offset = (16 * 32 + 16) * 4;
    expect(decodePng(image).data.slice(offset, offset + 4)).toEqual(Uint8ClampedArray.of(0, 0, 255, 255));
    for (const id of ['missing', 'mono']) {
      const result = await preview(id);
      expect(result.code).toBe(1);
      expect(parseJson(result).error?.issues).toMatchObject([{ path: 'variant' }]);
    }
    expect(await readFile(out)).toEqual(image);
  });

  it(
    'writes selected targets and leaves output untouched when a later build fails',
    async () => {
      const recipePath = await copyExample('minimal');
      const outDir = path.join(path.dirname(recipePath), 'dist');

      const built = await run([
        'build',
        recipePath,
        '--out',
        outDir,
        '--targets',
        'web,pwa,windows',
        '--manifest',
        '--json',
      ]);
      expect(built.code).toBe(0);
      expect(parseJson(built)).toMatchObject({
        ok: true,
        command: 'build',
        outDir,
        manifestPath: path.join(outDir, 'build-manifest.json'),
        files: expect.arrayContaining([
          expect.objectContaining({ path: 'web/favicon-32.png', target: 'web', format: 'png', width: 32, height: 32 }),
        ]),
      });
      expect(
        ['build-manifest.json', 'web/favicon.ico', 'web/icon-192.png', 'windows/icon.ico'].every((file) =>
          existsSync(path.join(outDir, file)),
        ),
      ).toBe(true);
      expect(existsSync(path.join(outDir, 'android'))).toBe(false);
      const before = await snapshotTree(outDir);

      const badTarget = await run(['build', recipePath, '--out', outDir, '--targets', 'web,amiga', '--json']);
      expect(badTarget.code).toBe(2);
      expect(parseJson(badTarget)).toMatchObject({ ok: false, error: { tag: 'UsageError' } });

      await writeFile(recipePath, '{"name":"Broken","layers":"nope"}');
      const badRecipe = await run(['build', recipePath, '--out', outDir, '--targets', 'web,pwa,windows', '--json']);
      expect(badRecipe.code).toBe(1);
      expect(parseJson(badRecipe)).toMatchObject({ ok: false, error: { code: 'invalid_recipe' } });
      expect(await snapshotTree(outDir)).toEqual(before);
    },
    Slow,
  );
});

describe('Node API', () => {
  it(
    'uses the recipe directory for definition defaults and the working directory for build options',
    async () => {
      const recipe = await copyExample('minimal');
      const dir = await makeTempDir();
      const icon = defineIcon({ recipe, targets: {}, output: { dir: 'generated', exports: [{ file: 'mark.svg' }] } });
      const saved = await icon.build();
      expect(saved.outDir).toBe(path.join(path.dirname(recipe), 'generated'));
      const override = await icon.build({ dir: path.relative(process.cwd(), dir) });
      expect(override.outDir).toBe(dir);
      expect(existsSync(path.join(dir, 'mark.svg'))).toBe(true);
    },
    Slow,
  );

  it('builds standalone files from the same recipe in the CLI and API without enabling a platform', async () => {
    const recipe = await linkedRecipePath();
    const dir = path.join(path.dirname(recipe), 'build');
    const document = {
      $version: 1,
      layers: [{ type: 'image', src: 'symbol.svg' }],
      targets: {},
      variants: { mark: { name: 'Mark', background: { fill: 'transparent' } } },
      output: { dir, exports: [{ file: 'art/mark.svg', variant: 'mark' }] },
    } satisfies IconDefinition;
    await writeFile(recipe, JSON.stringify(document));
    const validation = await run(['validate', recipe]);
    expect(validation.stdout).toContain('Exports: art/mark.svg');
    expect(validation.stdout).not.toMatch(/Targets:|Favicon:|Android themed:/);
    const cli = await run(['build', recipe, '--json']);
    expect(parseJson(cli)).toMatchObject({ ok: true, files: [{ path: 'art/mark.svg', target: 'custom' }] });
    const icon = defineIcon({ recipe });
    const result = await icon.build();
    expect(result.manifest.targets).toEqual([]);
    expect(result.files).toEqual(parseJson(cli).files);
    await expect(icon.build({ exports: [] })).rejects.toThrow(/No targets to build/);
    expect(existsSync(path.join(dir, 'art/mark.svg'))).toBe(true);
  });

  it(
    'builds inline definitions, spreads shared fields, and isolates per-build paths',
    async () => {
      const dir = await makeTempDir();
      const input = {
        name: 'Base',
        background: { fill: '#345678' },
        assets: { symbol: { svg: TestSvg } },
        layers: [{ type: 'image', asset: 'symbol' }],
        output: { dir, targets: { web: '.', pwa: 'icons' } },
      } satisfies IconDefinition;
      const base = defineIcon(input);
      const brand = defineIcon({ ...base, name: 'Orbit' });
      const result = await brand.build({ only: ['web', 'pwa'] });
      expect(result.manifestPath).toBeNull();
      expect(existsSync(path.join(dir, 'build-manifest.json'))).toBe(false);
      expect(result.files).toEqual(result.manifest.artifacts);
      expect(result.manifest).toMatchObject({ iconName: 'Orbit', recipePath: '<inline>', targets: ['web', 'pwa'] });
      expect(result.files).toContainEqual(expect.objectContaining({ path: 'favicon.svg' }));
      expect(result.files).toContainEqual(expect.objectContaining({ path: 'icons/icon-512.png' }));
      expect(await readFile(path.join(dir, 'head.html'), 'utf8')).toContain('href="/icons/apple-touch-icon.png"');
      expect(result.files).not.toContainEqual(expect.objectContaining({ path: 'icons/manifest.webmanifest' }));
      expect(await readFile(path.join(dir, 'head.html'), 'utf8')).not.toContain('rel="manifest"');
      expect(result.manifest.integration.join(' ')).toContain('targets.pwa.manifest');
      const other = await base.build({ dir: path.join(dir, 'other'), targets: { web: 'favicons' }, only: ['web'] });
      expect(other.files).toContainEqual(expect.objectContaining({ path: 'favicons/favicon.ico' }));
      expect(other.manifest.iconName).toBe('Base');
      expect(other.manifest.inputHashes.recipe).not.toBe(result.manifest.inputHashes.recipe);
      expect({ ...base }).toEqual(input);
    },
    Slow,
  );

  it(
    'composes a file with named overrides and uses the same output settings in the CLI',
    async () => {
      const recipe = await linkedRecipePath();
      const dir = path.join(path.dirname(recipe), 'build');
      const doc = {
        $version: 1,
        name: 'First',
        assets: { logo: { src: 'symbol.svg' } },
        variables: { Primary: '#315BDB', Accent: '#FFFFFF' },
        background: { fill: '$Primary' },
        layers: [{ type: 'image', asset: 'logo', fill: '$Accent' }],
        targets: {
          web: {},
          pwa: {},
          windows: { enabled: false },
        },
        output: { dir, manifest: true, targets: { web: 'public', pwa: 'public/pwa' } },
      };
      await writeFile(recipe, JSON.stringify(doc));
      const icon = defineIcon({
        recipe,
        variables: { Primary: '#FF8000' },
        assets: { spare: { src: 'symbol.svg' } },
        targets: { windows: { padding: 10 } },
        output: { targets: { pwa: 'public/app' } },
      });
      const result = await icon.build();
      expect(result.manifest.targets).toEqual(['web', 'pwa']);
      expect(result.files).toContainEqual(expect.objectContaining({ path: 'public/app/icon-512.png' }));
      expect(result.files).toContainEqual(expect.objectContaining({ path: 'public/favicon.ico' }));
      expect(result.manifest.inputHashes.files).toHaveProperty(['symbol.svg']);
      expect(await readFile(path.join(dir, 'public/favicon.svg'), 'utf8')).toMatch(/#FF8000/i);
      expect(await readFile(recipe, 'utf8')).toBe(JSON.stringify(doc));
      const cli = await run(['build', recipe, '--json']);
      expect(parseJson(cli)).toMatchObject({
        ok: true,
        outDir: dir,
        manifestPath: path.join(dir, 'build-manifest.json'),
      });
      expect(existsSync(path.join(dir, 'public/pwa/icon-512.png'))).toBe(true);
      expect(existsSync(path.join(dir, 'public/app/icon-512.png'))).toBe(false);
      const optOut = await run(['build', recipe, '--no-manifest', '--targets', 'web', '--json']);
      expect(parseJson(optOut)).toMatchObject({ ok: true, manifestPath: null });
      expect(existsSync(path.join(dir, 'build-manifest.json'))).toBe(false);
      const dest = path.join(dir, 'separate');
      expect((await run(['build', recipe, '--out-dir', dest, '--targets', 'web'])).code).toBe(0);
      expect(existsSync(path.join(dest, 'public/favicon.ico'))).toBe(true);
      expect(existsSync(path.join(dest, 'build-manifest.json'))).toBe(true);
      await writeFile(recipe, JSON.stringify({ ...doc, name: 'Second' }));
      const updated = await icon.build({ dir: dest, only: ['web'], manifest: false });
      expect(updated.manifest.iconName).toBe('Second');
      expect(updated.manifestPath).toBeNull();
      expect(existsSync(path.join(dest, 'build-manifest.json'))).toBe(false);
    },
    Slow,
  );

  it(
    'rejects traversal, conflicting paths, and invalid inline settings before publication',
    async () => {
      const dir = await makeTempDir();
      const icon = defineIcon({ recipe: path.join(Examples, 'minimal', 'icon.json') });
      for (const web of [
        '../escape',
        'app/../icons',
        'icons\u2028/../../outside',
        '/root',
        'C:/icons',
        String.raw`..\outside`,
      ]) {
        await expect(icon.build({ dir, targets: { web } })).rejects.toThrow(/output.targets.web/);
      }
      await expect(defineIcon({ layers: [], targets: { web: { padding: 80 } } }).build({ dir })).rejects.toThrow(
        /padding/,
      );
      await expect(
        icon.build({ dir, only: ['web', 'pwa'], targets: { web: '.', pwa: 'favicon.ico' } }),
      ).rejects.toThrow(/conflicts/);
      expect(await readdir(dir)).toEqual([]);
    },
    Slow,
  );

  it(
    'returns the written manifest and keeps Web independent of PWA',
    async () => {
      const icon = defineIcon({ recipe: path.join(Examples, 'minimal', 'icon.json') });
      const result = await icon.build({
        dir: path.join(await makeTempDir(), 'icons'),
        only: ['web'],
        manifest: true,
      });
      expect(result.manifest.targets).toEqual(['web']);
      expect(result.manifest.artifacts.every((file) => file.target === 'web')).toBe(true);
      expect(result.files).toContainEqual(expect.objectContaining({ path: 'web/favicon.ico' }));
      expect(result.files).not.toContainEqual(expect.objectContaining({ path: 'web/manifest.webmanifest' }));
      const manifestPath = path.join(result.outDir, 'build-manifest.json');
      expect(result.manifestPath).toBe(manifestPath);
      expect(JSON.parse(await readFile(manifestPath, 'utf8'))).toEqual(result.manifest);
      expect(result.files).toEqual(result.manifest.artifacts);
      expect(result.files).toContainEqual({
        target: 'web',
        path: 'web/favicon-16.png',
        format: 'png',
        width: 16,
        height: 16,
        alpha: 'preserve',
        bytes: expect.any(Number),
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      });
    },
    Slow,
  );
});

describe('built CLI', () => {
  const execFileAsync = promisify(execFile);

  it(
    'resolves saved paths from the recipe and --out from the caller',
    async () => {
      const cwd = await makeTempDir();
      const recipe = await linkedRecipePath();
      const folder = path.dirname(recipe);
      const runBuild = async (...args: Array<string>) => {
        const { stdout } = await execFileAsync(process.execPath, [BinPath, 'build', recipe, '--json', ...args], {
          cwd,
        });
        return Schema.decodeUnknownSync(OutputSchema)(JSON.parse(stdout));
      };
      const definition = {
        $version: 1,
        layers: [{ type: 'image', src: 'symbol.svg' }],
        targets: {},
        output: { exports: [{ file: 'art/logo.svg' }] },
      };
      await writeFile(recipe, JSON.stringify(definition));
      expect((await runBuild()).outDir).toBe(folder);
      expect(existsSync(path.join(folder, 'art/logo.svg'))).toBe(true);
      await writeFile(recipe, JSON.stringify({ ...definition, output: { ...definition.output, dir: 'build' } }));
      expect((await runBuild()).outDir).toBe(path.join(folder, 'build'));
      expect(existsSync(path.join(folder, 'build/art/logo.svg'))).toBe(true);
      expect((await runBuild('--out', 'build')).outDir).toBe(path.join(await realpath(cwd), 'build'));
      expect(existsSync(path.join(cwd, 'build/art/logo.svg'))).toBe(true);
    },
    Slow,
  );

  it('executes the bundled CLI entrypoint and returns valid JSON', async () => {
    if (!existsSync(BinPath)) {
      throw new Error(`${BinPath} is missing; run "pnpm build" first`);
    }
    const { stdout } = await execFileAsync(process.execPath, [
      BinPath,
      'validate',
      path.join(Examples, 'minimal', 'icon.json'),
      '--json',
    ]);
    expect(JSON.parse(stdout)).toMatchObject({ ok: true, command: 'validate' });
  });
});
