import { execFile } from 'node:child_process';

import { Effect } from 'effect';
import sharp from 'sharp';

import { SharpImageEngine } from '#packaging/sharp-engine';
import { LiquidGlassRenderer, LiquidGlassSpecVersion } from '#renderer/icon-renderer';
import type { IconRenderer } from '#renderer/renderer';
import { DefaultRenderer } from '#renderer/session';

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

export interface DoctorCheck {
  readonly id: 'node' | 'sharp' | 'renderer' | 'liquid-glass' | 'xcode';
  readonly label: string;
  readonly status: CheckStatus;
  readonly detail: string;
  /** What to do when the status is `warn` or `fail`. */
  readonly remediation?: string;
}

export interface DoctorReport {
  /** False when any check failed. Warnings and skipped checks do not affect it. */
  readonly ok: boolean;
  readonly checks: ReadonlyArray<DoctorCheck>;
}

const MinimumNodeMajor = 24;
const SelfCheckSize = 64;
// A white glass disc with refraction, blur and a shadow on the default plate.
const SelfCheckRecipe = {
  layers: [
    {
      name: 'Disc',
      src: '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><circle cx="256" cy="256" r="256" fill="#fff"/></svg>',
      liquidGlass: { refraction: { enabled: true }, blur: { enabled: true, value: 50 } },
    },
  ],
} as const;

/**
 * Checks everything a build needs: Node.js, sharp, the selected renderer and, on macOS, Xcode's `actool`.
 * Never fails; each problem is a check with a remediation.
 */
export const runDoctor = Effect.fn('runDoctor')(function* (
  renderer: IconRenderer = DefaultRenderer,
): Effect.fn.Return<DoctorReport> {
  const checks: ReadonlyArray<DoctorCheck> = [
    checkNode(),
    yield* checkSharp(),
    yield* checkRenderer(renderer),
    yield* checkXcode(),
  ];
  return { ok: checks.every((check) => check.status !== 'fail'), checks };
});

function checkNode(): DoctorCheck {
  const version = process.versions.node;
  const major = Number.parseInt(version.split('.')[0] ?? '0', 10);
  return major >= MinimumNodeMajor
    ? { id: 'node', label: 'Node.js', status: 'pass', detail: `v${version}` }
    : {
        id: 'node',
        label: 'Node.js',
        status: 'fail',
        detail: `v${version} is older than ${MinimumNodeMajor}`,
        remediation: `Install Node.js ${MinimumNodeMajor} or later`,
      };
}

/** Renders a small glass icon and checks that the plate corners are clear and the disc is drawn. */
const checkRenderer = Effect.fnUntraced(function* (renderer: IconRenderer) {
  const builtIn = renderer === LiquidGlassRenderer;
  const id = builtIn ? 'liquid-glass' : 'renderer';
  const label = builtIn ? 'Liquid Glass engine' : renderer.info.renderer;
  return yield* Effect.tryPromise({
    try: async () => {
      const started = performance.now();
      const png = await renderer.renderPng(
        SelfCheckRecipe,
        { size: SelfCheckSize, mode: 'default', bare: false },
        SharpImageEngine,
      );
      const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const alphaAt = (x: number, y: number) => data[(y * info.width + x) * 4 + 3] ?? 0;
      const center = Math.floor(SelfCheckSize / 2);
      const isValid =
        info.width === SelfCheckSize &&
        info.height === SelfCheckSize &&
        alphaAt(0, 0) === 0 &&
        alphaAt(center, center) === 255;
      if (!isValid) {
        throw new Error('The self-check icon rendered with the wrong size or coverage');
      }
      return performance.now() - started;
    },
    catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
  }).pipe(
    Effect.map((elapsed): DoctorCheck => ({
      id,
      label,
      status: 'pass',
      detail: `${builtIn ? `OpenPencil and Skia, Liquid Composer ${LiquidGlassSpecVersion} contract` : renderer.info.mode}. Self-check rendered in ${Math.round(elapsed)} ms`,
    })),
    Effect.catch((error) =>
      Effect.succeed<DoctorCheck>({
        id,
        label,
        status: 'fail',
        detail: error.message,
        remediation: builtIn
          ? 'Reinstall dependencies, then report the failure with the output of `icon-studio doctor --json`'
          : 'Check that the renderer supports the default glass recipe and transparent corners.',
      }),
    ),
  );
});

const checkSharp = Effect.fnUntraced(function* () {
  return yield* Effect.tryPromise(() =>
    sharp({ create: { width: 1, height: 1, channels: 4, background: '#00000000' } })
      .png()
      .toBuffer(),
  ).pipe(
    Effect.map((): DoctorCheck => ({
      id: 'sharp',
      label: 'sharp',
      status: 'pass',
      detail: `sharp ${sharp.versions.sharp ?? 'unknown'}, libvips ${sharp.versions.vips}`,
    })),
    Effect.catch((error) =>
      Effect.succeed<DoctorCheck>({
        id: 'sharp',
        label: 'sharp',
        status: 'fail',
        detail: error.message,
        remediation: 'Reinstall dependencies so the sharp native binary for this platform is downloaded',
      }),
    ),
  );
});

const checkXcode = Effect.fnUntraced(function* () {
  if (process.platform !== 'darwin') {
    return {
      id: 'xcode',
      label: 'Xcode actool',
      status: 'skip',
      detail: 'Only checked on macOS; it is optional and only verifies .icon bundles locally',
    } satisfies DoctorCheck;
  }
  const actool = yield* Effect.promise(
    () =>
      new Promise<string | undefined>((resolve) => {
        execFile('xcrun', ['--find', 'actool'], (error, stdout) => resolve(error ? undefined : stdout.trim()));
      }),
  );
  const check: DoctorCheck = actool
    ? { id: 'xcode', label: 'Xcode actool', status: 'pass', detail: actool }
    : {
        id: 'xcode',
        label: 'Xcode actool',
        status: 'warn',
        detail: 'actool was not found',
        remediation: 'Install Xcode 26 or later and run `xcode-select --switch` to open .icon bundles locally',
      };
  return check;
});
