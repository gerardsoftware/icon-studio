#!/usr/bin/env node
/**
 * Reproducible renderer & CLI performance benchmark harness for Icon Studio.
 *
 * Measures:
 *   1. CLI cold startup (--version)
 *   2. CLI cold recipe validation (examples/glass-layers & assets/icon.json)
 *   3. CLI cold single preview (1024px) and realistic multi-target builds
 *   4. In-process warm repeated preview renders (512px RGBA interactive edits,
 *      512px full recompute, 1024px master PNG) + RSS / V8 heap memory tracking
 *
 * Usage:
 *   node scripts/bench-renderer.mjs [--root <dir>] [--recipes-root <dir>] [--out <file.json>]
 *   node scripts/bench-renderer.mjs --compare <baseline.json> <candidate.json>
 *   node scripts/bench-renderer.mjs --baseline <dir> --candidate <dir> [--out-dir <dir>]
 *
 * Options:
 *   --root <dir>          Repo or snapshot root containing apps/cli/dist & packages/core/dist (default: cwd)
 *   --recipes-root <dir>  Root providing examples/glass-layers/icon.json & assets/icon.json (default: --root)
 *   --label <name>        Label stored in the JSON report (default: basename of --root)
 *   --out <file.json>     Write structured JSON results to <file.json>
 *   --mode <all|cli|warm> Subset of benchmarks to run (default: all)
 *   --tail                Collect 40 samples for lower-layer edits and PNG renders
 *   --quick               Reduced iteration counts for a fast smoke check
 *   --compare <a> <b>     Compare two saved JSON benchmark reports
 *   --baseline <dir>      Run baseline root then --candidate root and compare directly
 *   --candidate <dir>     Candidate root (used with --baseline)
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

function printLine(line) {
  process.stdout.write(String(line) + '\n');
}

const THIS_FILE = import.meta.filename;
const TIME_BIN = existsSync('/usr/bin/time') ? '/usr/bin/time' : null;
const MB = 1024 * 1024;
const KB_PER_MB = 1024;

// ── CLI argument parsing ──

function parseArgs(argv) {
  const opts = {
    root: process.cwd(),
    recipesRoot: null,
    label: null,
    out: null,
    mode: 'all',
    quick: false,
    tail: false,
    compare: null,
    baseline: null,
    candidate: null,
    outDir: null,
    internalWarmWorker: false,
    workerConfig: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--root':
        opts.root = path.resolve(argv[++i]);
        break;
      case '--recipes-root':
        opts.recipesRoot = path.resolve(argv[++i]);
        break;
      case '--label':
        opts.label = argv[++i];
        break;
      case '--out':
        opts.out = path.resolve(argv[++i]);
        break;
      case '--out-dir':
        opts.outDir = path.resolve(argv[++i]);
        break;
      case '--mode':
        opts.mode = argv[++i];
        break;
      case '--tail':
        opts.tail = true;
        break;
      case '--quick':
        opts.quick = true;
        break;
      case '--compare':
        opts.compare = [path.resolve(argv[++i]), path.resolve(argv[++i])];
        break;
      case '--baseline':
        opts.baseline = path.resolve(argv[++i]);
        break;
      case '--candidate':
        opts.candidate = path.resolve(argv[++i]);
        break;
      case '--internal-warm-worker':
        opts.internalWarmWorker = true;
        opts.workerConfig = argv[++i];
        break;
      case '-h':
      case '--help':
        printHelp();
        return process.exit(0);
      default:
        throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function printHelp() {
  printLine(`Usage:
  node scripts/bench-renderer.mjs [--root <dir>] [--recipes-root <dir>] [--out <file.json>]
  node scripts/bench-renderer.mjs --compare <baseline.json> <candidate.json>
  node scripts/bench-renderer.mjs --baseline <dir> --candidate <dir> [--out-dir <dir>]

Options:
  --root <dir>          Root with built apps/cli/dist and packages/core/dist (default: cwd)
  --recipes-root <dir>  Root with examples/glass-layers/icon.json and assets/icon.json (default: --root)
  --label <name>        Label for this run
  --out <file.json>     Save JSON results
  --mode <all|cli|warm> Benchmark subset (default: all)
  --tail                Collect 40 samples for lower-layer edits and PNG renders
  --quick               Use fewer iterations for a fast check
  --compare <a> <b>     Compare two saved JSON result files
  --baseline <dir>      Benchmark baseline root and --candidate root back-to-back
  --candidate <dir>     Candidate root for --baseline comparison`);
}

// ── Statistics helpers ──

function round(value, digits = 2) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function percentile(sorted, p) {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    runs: sorted.length,
    minMs: round(sorted[0]),
    medianMs: round(median),
    meanMs: round(sum / sorted.length),
    p95Ms: round(percentile(sorted, 95)),
    maxMs: round(sorted.at(-1)),
    samplesMs: values.map((v) => round(v)),
  };
}

function summarizeNumbers(values) {
  const valid = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) {
    return null;
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    median: round(median, 1),
    max: round(sorted.at(-1), 1),
  };
}

// ── Subprocess measurement ──

function runTimedNode(args, tmpDir, tag) {
  const statFile = TIME_BIN ? path.join(tmpDir, `${tag}.time`) : null;
  const cmd = TIME_BIN ?? process.execPath;
  const cmdArgs = TIME_BIN ? ['-f', '%M %U %S', '-o', statFile, process.execPath, ...args] : args;

  const t0 = performance.now();
  const proc = spawnSync(cmd, cmdArgs, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    },
  });
  const wallMs = performance.now() - t0;

  if (proc.error) {
    throw proc.error;
  }
  if (proc.status !== 0) {
    throw new Error(
      `Command failed (exit ${proc.status}): node ${args.join(' ')}\nstdout: ${proc.stdout}\nstderr: ${proc.stderr}`,
    );
  }

  let maxRssMB = null;
  let cpuMs = null;
  if (statFile && existsSync(statFile)) {
    const raw = readFileSync(statFile, 'utf8').trim();
    const parts = raw.split(/\s+/).map(Number);
    if (parts.length >= 3 && parts.every(Number.isFinite)) {
      maxRssMB = parts[0] / KB_PER_MB;
      cpuMs = (parts[1] + parts[2]) * 1000;
    }
    rmSync(statFile, { force: true });
  }

  return {
    wallMs,
    maxRssMB,
    cpuMs,
    stdout: proc.stdout,
    stderr: proc.stderr,
  };
}

function measureCliCase({ name, runs, buildArgs, tmpDir, verify }) {
  const wallSamples = [];
  const rssSamples = [];
  const cpuSamples = [];
  let details = null;

  for (let i = 0; i < runs; i++) {
    const runDir = path.join(tmpDir, `${name.replaceAll(/[^a-z0-9_-]/gi, '_')}-run-${i}`);
    const args = buildArgs(runDir, i);
    const res = runTimedNode(args, tmpDir, `stat-${i}`);
    wallSamples.push(res.wallMs);
    if (res.maxRssMB !== null) {
      rssSamples.push(res.maxRssMB);
    }
    if (res.cpuMs !== null) {
      cpuSamples.push(res.cpuMs);
    }
    if (verify) {
      details = verify(res.stdout, runDir);
    }
    rmSync(runDir, { recursive: true, force: true });
  }

  const rss = summarizeNumbers(rssSamples);
  const cpu = summarizeNumbers(cpuSamples);
  return {
    name,
    kind: 'cli',
    ...summarize(wallSamples),
    peakRssMB: rss?.median ?? null,
    maxPeakRssMB: rss?.max ?? null,
    medianCpuMs: cpu?.median ?? null,
    details,
  };
}

// ── Warm preview worker (runs in its own isolated Node process) ──

function snapshotMemory() {
  const mem = process.memoryUsage();
  const ru = process.resourceUsage();
  return {
    rssMB: round(mem.rss / MB, 1),
    heapUsedMB: round(mem.heapUsed / MB, 1),
    heapTotalMB: round(mem.heapTotal / MB, 1),
    externalMB: round(mem.external / MB, 1),
    arrayBuffersMB: round(mem.arrayBuffers / MB, 1),
    peakRssMB: round(ru.maxRSS / KB_PER_MB, 1),
  };
}

function cloneRecipe(recipe) {
  return structuredClone(recipe);
}

function nudgeTopLayer(recipe, step) {
  const next = cloneRecipe(recipe);
  const layer = next.layers[0];
  if (!layer) {
    return next;
  }
  // Strictly non-zero, unique offset per frame so every frame exercises a real edit (no cache collision with warmup 0,0).
  const dx = (step + 1) * 2;
  const dy = (step % 2 === 0 ? 1 : -1) * (step + 1);
  if (layer.type === 'group' && Array.isArray(layer.layers) && layer.layers[0]) {
    const child = layer.layers[0];
    child.layout = { ...(child.layout ?? {}), x: (child.layout?.x ?? 0) + dx, y: (child.layout?.y ?? 0) + dy };
  } else {
    layer.layout = { ...(layer.layout ?? {}), x: (layer.layout?.x ?? 0) + dx, y: (layer.layout?.y ?? 0) + dy };
  }
  return next;
}

function mutateLowerGlassLayer(recipe, step) {
  const next = cloneRecipe(recipe);
  // glass-layers has layers[0]=Accent, layers[1]=Symbol, layers[2]=Plate
  const lower = next.layers[1] ?? next.layers[0];
  if (lower) {
    lower.layout = { ...(lower.layout ?? {}), x: (lower.layout?.x ?? 0) + (step + 1) * 4 };
    if (lower.liquidGlass && typeof lower.liquidGlass === 'object') {
      lower.liquidGlass = {
        ...lower.liquidGlass,
        specularIntensity: 55 + ((step * 7) % 35),
      };
    }
  }
  return next;
}

async function runWarmWorker(configJson) {
  const config = JSON.parse(configJson);
  const { root, recipes, quick, tail } = config;
  const coreEntry = path.join(root, 'packages/core/dist/index.js');
  const corePkgJson = path.join(root, 'packages/core/package.json');

  // Repeat the short edit range with distinct subpixel offsets. A monotonically
  // increasing offset would move the artwork outside the canvas mid-run.
  const editStep = (i, span) => (tail ? (i % span) + Math.floor(i / span) * 0.09 : i);
  const memStart = snapshotMemory();
  const tImport0 = performance.now();
  const core = await import(pathToFileURL(coreEntry).href);
  const req = createRequire(corePkgJson);
  const { Effect } = await import(pathToFileURL(req.resolve('effect')).href);

  const resolvedGlass = await Effect.runPromise(core.loadAndResolveRecipe(recipes.glassLayers));
  const resolvedProd = await Effect.runPromise(core.loadAndResolveRecipe(recipes.iconStudio));
  const importAndResolveMs = performance.now() - tImport0;
  const memAfterImport = snapshotMemory();

  const glass512 = core.deriveRenderVariant(resolvedGlass, { size: 512, enclosure: 'squircle' });
  const prod512 = core.deriveRenderVariant(resolvedProd, { size: 512, enclosure: 'squircle' });
  const glass1024 = core.deriveRenderVariant(resolvedGlass, { size: 1024, enclosure: 'squircle' });

  const rendererInfo = core.DefaultRenderer?.info ?? null;
  const engine = core.SharpImageEngine;
  const renderer = core.DefaultRenderer;

  async function benchPreview({ name, baseVariant, frames, mutate }) {
    const preview = core.createPreviewRenderer(engine, renderer);
    const opts = {
      size: baseVariant.size,
      mode: baseVariant.mode,
      bare: baseVariant.bare,
      flat: baseVariant.flat,
      enclosure: baseVariant.enclosure,
      adaptDarkArtwork: baseVariant.adaptDarkArtwork,
    };

    // 1 warmup frame (populates renderer caches, lazy engines, etc.)
    const warmStart = performance.now();
    const warmRgba = await preview(baseVariant.recipe, opts);
    const warmupMs = performance.now() - warmStart;
    if (warmRgba.length !== opts.size * opts.size * 4) {
      throw new Error(`${name}: unexpected RGBA length ${warmRgba.length}`);
    }

    if (typeof globalThis.gc === 'function') {
      globalThis.gc();
    }
    const memBefore = snapshotMemory();
    const samples = [];
    let nonZeroPixels = 0;

    for (let i = 0; i < frames; i++) {
      const frameRecipe = mutate(baseVariant.recipe, mutate === mutateLowerGlassLayer ? editStep(i, 5) : i);
      const t0 = performance.now();
      const rgba = await preview(frameRecipe, opts);
      const dt = performance.now() - t0;
      if (rgba.length !== opts.size * opts.size * 4) {
        throw new Error(`${name}: frame ${i} invalid RGBA length ${rgba.length}`);
      }
      // Sample center pixel alpha to verify non-empty output
      const centerAlpha = rgba[(Math.floor(opts.size / 2) * opts.size + Math.floor(opts.size / 2)) * 4 + 3];
      if (centerAlpha > 0) {
        nonZeroPixels++;
      }
      samples.push(dt);
    }

    const memAfter = snapshotMemory();
    if (typeof globalThis.gc === 'function') {
      globalThis.gc();
    }
    const memPostGc = snapshotMemory();

    if (nonZeroPixels !== frames) {
      throw new Error(`${name}: expected non-empty center pixel on all ${frames} frames, got ${nonZeroPixels}`);
    }

    return {
      name,
      kind: 'warm',
      warmupMs: round(warmupMs),
      ...summarize(samples),
      peakRssMB: memAfter.peakRssMB,
      rssAfterMB: memAfter.rssMB,
      heapBeforeMB: memBefore.heapUsedMB,
      heapAfterMB: memAfter.heapUsedMB,
      heapPostGcMB: memPostGc.heapUsedMB,
      heapRetainedDeltaMB: round(memPostGc.heapUsedMB - memBefore.heapUsedMB, 1),
    };
  }

  async function benchRenderPng({ name, baseVariant, frames }) {
    const opts = {
      size: baseVariant.size,
      mode: baseVariant.mode,
      bare: baseVariant.bare,
      flat: baseVariant.flat,
      enclosure: baseVariant.enclosure,
      adaptDarkArtwork: baseVariant.adaptDarkArtwork,
    };

    const warmStart = performance.now();
    const warmPng = await renderer.renderPng(baseVariant.recipe, opts, engine);
    const warmupMs = performance.now() - warmStart;
    if (warmPng.length < 8 || warmPng[0] !== 0x89 || warmPng[1] !== 0x50) {
      throw new Error(`${name}: invalid PNG header`);
    }

    if (typeof globalThis.gc === 'function') {
      globalThis.gc();
    }
    const memBefore = snapshotMemory();
    const samples = [];
    let lastBytes = 0;

    for (let i = 0; i < frames; i++) {
      const frameRecipe = nudgeTopLayer(baseVariant.recipe, editStep(i, 4));
      const t0 = performance.now();
      const png = await renderer.renderPng(frameRecipe, opts, engine);
      const dt = performance.now() - t0;
      if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50) {
        throw new Error(`${name}: frame ${i} invalid PNG header`);
      }
      lastBytes = png.length;
      samples.push(dt);
    }

    const memAfter = snapshotMemory();
    if (typeof globalThis.gc === 'function') {
      globalThis.gc();
    }
    const memPostGc = snapshotMemory();

    return {
      name,
      kind: 'warm',
      warmupMs: round(warmupMs),
      ...summarize(samples),
      peakRssMB: memAfter.peakRssMB,
      rssAfterMB: memAfter.rssMB,
      heapBeforeMB: memBefore.heapUsedMB,
      heapAfterMB: memAfter.heapUsedMB,
      heapPostGcMB: memPostGc.heapUsedMB,
      heapRetainedDeltaMB: round(memPostGc.heapUsedMB - memBefore.heapUsedMB, 1),
      details: { pngBytes: lastBytes },
    };
  }

  const results = [];
  results.push(
    {
      name: 'warm:import-and-resolve',
      kind: 'warm',
      runs: 1,
      minMs: round(importAndResolveMs),
      medianMs: round(importAndResolveMs),
      meanMs: round(importAndResolveMs),
      p95Ms: round(importAndResolveMs),
      maxMs: round(importAndResolveMs),
      samplesMs: [round(importAndResolveMs)],
      peakRssMB: memAfterImport.peakRssMB,
      rssAfterMB: memAfterImport.rssMB,
      heapAfterMB: memAfterImport.heapUsedMB,
    },
    await benchPreview({
      name: 'warm:preview-512:glass-layers:top-edit',
      baseVariant: glass512,
      frames: quick ? 4 : 8,
      mutate: nudgeTopLayer,
    }),
    await benchPreview({
      name: 'warm:preview-512:glass-layers:full-recompute',
      baseVariant: glass512,
      frames: tail ? 40 : quick ? 3 : 5,
      mutate: mutateLowerGlassLayer,
    }),
    await benchPreview({
      name: 'warm:preview-512:icon-studio:edit',
      baseVariant: prod512,
      frames: quick ? 4 : 8,
      mutate: nudgeTopLayer,
    }),
    await benchRenderPng({
      name: 'warm:render-png-1024:glass-layers',
      baseVariant: glass1024,
      frames: tail ? 40 : quick ? 2 : 4,
    }),
  );

  const memEnd = snapshotMemory();
  const payload = {
    rendererInfo,
    memoryTimeline: {
      start: memStart,
      afterImport: memAfterImport,
      end: memEnd,
    },
    metrics: results,
  };

  process.stdout.write(`__BENCH_WARM_JSON__${JSON.stringify(payload)}\n`);
}

// ── Suite orchestration ──

function readTargetMeta(root) {
  const snapshotMetaPath = path.join(root, 'SNAPSHOT_META.json');
  if (existsSync(snapshotMetaPath)) {
    const snap = JSON.parse(readFileSync(snapshotMetaPath, 'utf8'));
    return {
      sourceType: 'snapshot',
      createdAt: snap.createdAt,
      gitHead: snap.gitHead,
      gitBranch: snap.gitBranch,
      cliDistHashes: snap.cliDistHashes,
    };
  }
  const git = spawnSync('git', ['-C', root, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  const branch = spawnSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' });
  const dirty = spawnSync('git', ['-C', root, 'status', '--short'], { encoding: 'utf8' });
  return {
    sourceType: 'working-tree',
    gitHead: git.status === 0 ? git.stdout.trim() : null,
    gitBranch: branch.status === 0 ? branch.stdout.trim() : null,
    dirtyFiles: dirty.status === 0 ? dirty.stdout.trim().split('\n').filter(Boolean).length : null,
  };
}

function runSuite({ root, recipesRoot, label, mode, quick, tail }) {
  const cliBin = path.join(root, 'apps/cli/dist/bin.js');
  const coreDist = path.join(root, 'packages/core/dist/index.js');
  if (mode !== 'warm' && !existsSync(cliBin)) {
    throw new Error(`Missing built CLI entry: ${cliBin}`);
  }
  if (!existsSync(coreDist)) {
    throw new Error(`Missing built core entry: ${coreDist}`);
  }

  const effectiveRecipesRoot = recipesRoot ?? root;
  const recipes = {
    glassLayers: path.join(effectiveRecipesRoot, 'examples/glass-layers/icon.json'),
    iconStudio: path.join(effectiveRecipesRoot, 'assets/icon.json'),
  };
  for (const [k, p] of Object.entries(recipes)) {
    if (!existsSync(p)) {
      throw new Error(`Missing benchmark recipe (${k}): ${p}`);
    }
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'icon-studio-bench-'));
  const metrics = [];
  let rendererInfo = null;
  let warmMemoryTimeline = null;

  try {
    if (mode === 'all' || mode === 'cli') {
      metrics.push(
        measureCliCase({
          name: 'cli:version',
          runs: quick ? 3 : 5,
          tmpDir,
          buildArgs: () => [cliBin, '--version'],
          verify: (stdout) => ({ version: stdout.trim() }),
        }),
        measureCliCase({
          name: 'cli:validate:glass-layers',
          runs: quick ? 3 : 5,
          tmpDir,
          buildArgs: () => [cliBin, 'validate', recipes.glassLayers, '--json'],
          verify: (stdout) => {
            const parsed = JSON.parse(stdout);
            if (!parsed.ok) {
              throw new Error('validate glass-layers returned ok=false');
            }
            return { targets: parsed.report.targets.filter((t) => t.enabled).length };
          },
        }),
        measureCliCase({
          name: 'cli:validate:icon-studio',
          runs: quick ? 3 : 5,
          tmpDir,
          buildArgs: () => [cliBin, 'validate', recipes.iconStudio, '--json'],
          verify: (stdout) => {
            const parsed = JSON.parse(stdout);
            if (!parsed.ok) {
              throw new Error('validate icon-studio returned ok=false');
            }
            return { targets: parsed.report.targets.filter((t) => t.enabled).length };
          },
        }),
        measureCliCase({
          name: 'cli:preview-1024:glass-layers',
          runs: quick ? 2 : 3,
          tmpDir,
          buildArgs: (runDir) => [
            cliBin,
            'preview',
            recipes.glassLayers,
            '--out',
            path.join(runDir, 'preview.png'),
            '--size',
            '1024',
            '--json',
          ],
          verify: (stdout) => {
            const parsed = JSON.parse(stdout);
            if (!parsed.ok || parsed.width !== 1024 || parsed.height !== 1024) {
              throw new Error(`preview returned unexpected output: ${stdout}`);
            }
            return { width: parsed.width, height: parsed.height };
          },
        }),
        measureCliCase({
          name: 'cli:build:glass-layers',
          runs: quick ? 2 : 3,
          tmpDir,
          buildArgs: (runDir) => [cliBin, 'build', recipes.glassLayers, '--out', runDir, '--json'],
          verify: (stdout) => {
            const parsed = JSON.parse(stdout);
            if (!parsed.ok) {
              throw new Error('build glass-layers returned ok=false');
            }
            const totalBytes = parsed.files.reduce((acc, f) => acc + (f.bytes ?? 0), 0);
            return { fileCount: parsed.files.length, totalBytes };
          },
        }),
        measureCliCase({
          name: 'cli:build:icon-studio',
          runs: quick ? 2 : 3,
          tmpDir,
          buildArgs: (runDir) => [cliBin, 'build', recipes.iconStudio, '--out', runDir, '--json'],
          verify: (stdout) => {
            const parsed = JSON.parse(stdout);
            if (!parsed.ok) {
              throw new Error('build icon-studio returned ok=false');
            }
            const totalBytes = parsed.files.reduce((acc, f) => acc + (f.bytes ?? 0), 0);
            return { fileCount: parsed.files.length, totalBytes };
          },
        }),
      );
    }

    if (mode === 'all' || mode === 'warm') {
      const workerCfg = JSON.stringify({ root, recipes, quick, tail });
      const workerProc = spawnSync(process.execPath, ['--expose-gc', THIS_FILE, '--internal-warm-worker', workerCfg], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });
      if (workerProc.error) {
        throw workerProc.error;
      }
      if (workerProc.status !== 0) {
        throw new Error(
          `Warm benchmark worker failed (exit ${workerProc.status}):\nstdout: ${workerProc.stdout}\nstderr: ${workerProc.stderr}`,
        );
      }
      const marker = '__BENCH_WARM_JSON__';
      const line = workerProc.stdout.split('\n').find((entry) => entry.startsWith(marker));
      if (!line) {
        throw new Error(`Warm worker did not emit marker. Output:\n${workerProc.stdout}\n${workerProc.stderr}`);
      }
      const warmData = JSON.parse(line.slice(marker.length));
      rendererInfo = warmData.rendererInfo;
      warmMemoryTimeline = warmData.memoryTimeline;
      metrics.push(...warmData.metrics);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  return {
    schemaVersion: 1,
    timestamp: new Date().toISOString(),
    label: label ?? path.basename(root),
    root,
    recipesRoot: effectiveRecipesRoot,
    quick,
    tail,
    mode,
    environment: {
      nodeVersion: process.version,
      platform: `${os.platform()}-${os.arch()}`,
      cpuModel: os.cpus()[0]?.model ?? 'unknown',
      cpuCount: os.cpus().length,
      totalMemGB: round(os.totalmem() / (1024 * 1024 * 1024), 1),
      timeBinary: TIME_BIN,
    },
    target: readTargetMeta(root),
    rendererInfo,
    warmMemoryTimeline,
    metrics,
  };
}

// ── Formatting & comparison ──

function pad(str, len, align = 'left') {
  const s = String(str);
  if (s.length >= len) {
    return s;
  }
  const fill = ' '.repeat(len - s.length);
  return align === 'right' ? fill + s : s + fill;
}

function fmtMs(v) {
  return v === null || v === undefined ? 'n/a' : `${v.toFixed(1)} ms`;
}

function fmtMB(v) {
  return v === null || v === undefined ? 'n/a' : `${v.toFixed(1)} MB`;
}

function printReport(report) {
  printLine(`\n=== Icon Studio Renderer Benchmark: ${report.label} ===`);
  printLine(
    `Root: ${report.root}\nRecipes: ${report.recipesRoot}\nNode: ${report.environment.nodeVersion} | ${report.environment.platform} | ${report.environment.cpuCount}x ${report.environment.cpuModel}`,
  );
  if (report.rendererInfo) {
    printLine(`Renderer: ${JSON.stringify(report.rendererInfo)}`);
  }

  const headers = [
    pad('Benchmark', 46),
    pad('Runs', 5, 'right'),
    pad('Median', 11, 'right'),
    pad('Min', 11, 'right'),
    pad('P95', 11, 'right'),
    pad('Peak RSS', 11, 'right'),
    'Notes',
  ];
  printLine('\n' + headers.join('  '));
  printLine('-'.repeat(116));

  for (const m of report.metrics) {
    const notes = [];
    if (m.warmupMs !== undefined) {
      notes.push(`warmup ${m.warmupMs.toFixed(0)}ms`);
    }
    if (m.heapPostGcMB !== undefined) {
      notes.push(`heap ${m.heapBeforeMB}→${m.heapPostGcMB}MB`);
    }
    if (m.details?.fileCount !== undefined) {
      notes.push(`${m.details.fileCount} files (${(m.details.totalBytes / 1024).toFixed(0)}KB)`);
    }
    if (m.details?.pngBytes !== undefined) {
      notes.push(`png ${(m.details.pngBytes / 1024).toFixed(0)}KB`);
    }
    if (m.medianCpuMs !== undefined && m.medianCpuMs !== null) {
      notes.push(`cpu ${m.medianCpuMs.toFixed(0)}ms`);
    }

    printLine(
      [
        pad(m.name, 46),
        pad(m.runs, 5, 'right'),
        pad(fmtMs(m.medianMs), 11, 'right'),
        pad(fmtMs(m.minMs), 11, 'right'),
        pad(fmtMs(m.p95Ms), 11, 'right'),
        pad(fmtMB(m.peakRssMB), 11, 'right'),
        notes.join(', '),
      ].join('  '),
    );
  }

  if (report.warmMemoryTimeline) {
    const { start, afterImport, end } = report.warmMemoryTimeline;
    printLine(
      `\nWarm Worker Memory: start RSS ${start.rssMB}MB (heap ${start.heapUsedMB}MB) -> ` +
        `after import RSS ${afterImport.rssMB}MB (heap ${afterImport.heapUsedMB}MB) -> ` +
        `end RSS ${end.rssMB}MB (heap ${end.heapUsedMB}MB, peak RSS ${end.peakRssMB}MB)`,
    );
  }
}

function fmtPct(base, cand) {
  if (base === null || base === undefined || cand === null || cand === undefined || base === 0) {
    return 'n/a';
  }
  const pct = ((cand - base) / base) * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

function fmtSpeedup(base, cand) {
  if (!base || !cand) {
    return 'n/a';
  }
  return `${(base / cand).toFixed(2)}x`;
}

function printComparison(baseline, candidate) {
  printLine(`\n=== Comparison: ${baseline.label} (baseline) -> ${candidate.label} (candidate) ===`);
  printLine(`Baseline:  ${baseline.root} (${baseline.timestamp})`);
  printLine(`Candidate: ${candidate.root} (${candidate.timestamp})`);

  const candByName = new Map(candidate.metrics.map((m) => [m.name, m]));
  const headers = [
    pad('Benchmark', 46),
    pad('Base Med', 10, 'right'),
    pad('Cand Med', 10, 'right'),
    pad('Delta %', 9, 'right'),
    pad('Speedup', 8, 'right'),
    pad('Base RSS', 10, 'right'),
    pad('Cand RSS', 10, 'right'),
    pad('RSS %', 9, 'right'),
  ];
  printLine('\n' + headers.join('  '));
  printLine('-'.repeat(126));

  for (const b of baseline.metrics) {
    const c = candByName.get(b.name);
    if (!c) {
      printLine(`${pad(b.name, 46)}  (missing in candidate)`);
      continue;
    }
    printLine(
      [
        pad(b.name, 46),
        pad(fmtMs(b.medianMs), 10, 'right'),
        pad(fmtMs(c.medianMs), 10, 'right'),
        pad(fmtPct(b.medianMs, c.medianMs), 9, 'right'),
        pad(fmtSpeedup(b.medianMs, c.medianMs), 8, 'right'),
        pad(fmtMB(b.peakRssMB), 10, 'right'),
        pad(fmtMB(c.peakRssMB), 10, 'right'),
        pad(fmtPct(b.peakRssMB, c.peakRssMB), 9, 'right'),
      ].join('  '),
    );
    if (b.details?.fileCount !== undefined && c.details?.fileCount !== undefined) {
      if (b.details.fileCount !== c.details.fileCount) {
        printLine(
          `  ! fileCount changed: ${b.details.fileCount} -> ${c.details.fileCount} (bytes ${b.details.totalBytes} -> ${c.details.totalBytes})`,
        );
      }
    }
  }
}

// ── Entrypoint ──

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.internalWarmWorker) {
    await runWarmWorker(opts.workerConfig);
    return;
  }

  if (opts.compare) {
    const [basePath, candPath] = opts.compare;
    const baseline = JSON.parse(readFileSync(basePath, 'utf8'));
    const candidate = JSON.parse(readFileSync(candPath, 'utf8'));
    printComparison(baseline, candidate);
    return;
  }

  if (opts.baseline || opts.candidate) {
    if (!opts.baseline || !opts.candidate) {
      throw new Error('Both --baseline and --candidate must be provided together.');
    }
    const recipesRoot = opts.recipesRoot ?? opts.baseline;
    const baseReport = runSuite({
      root: opts.baseline,
      recipesRoot,
      label: 'baseline',
      mode: opts.mode,
      quick: opts.quick,
      tail: opts.tail,
    });
    printReport(baseReport);

    const candReport = runSuite({
      root: opts.candidate,
      recipesRoot,
      label: 'candidate',
      mode: opts.mode,
      quick: opts.quick,
      tail: opts.tail,
    });
    printReport(candReport);

    printComparison(baseReport, candReport);

    if (opts.outDir) {
      writeFileSync(path.join(opts.outDir, 'baseline.json'), JSON.stringify(baseReport, null, 2) + '\n');
      writeFileSync(path.join(opts.outDir, 'candidate.json'), JSON.stringify(candReport, null, 2) + '\n');
    }
    return;
  }

  const report = runSuite({
    root: opts.root,
    recipesRoot: opts.recipesRoot,
    label: opts.label,
    mode: opts.mode,
    quick: opts.quick,
    tail: opts.tail,
  });
  printReport(report);

  if (opts.out) {
    writeFileSync(opts.out, JSON.stringify(report, null, 2) + '\n');
    printLine(`\nSaved JSON report to: ${opts.out}`);
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
}
