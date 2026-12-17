import { log, spinner } from '@clack/prompts';
import { CrustError } from 'crustjs';
import type { InvocationIO } from 'crustjs';
import type { DoctorCheck, IconStudioError, ValidationIssue } from '@icon-studio/core';
import { Cause, Effect, Exit, Predicate } from 'effect';

/** The `error` object of a failed command's JSON output. */
export interface ErrorPayload {
  readonly tag: string;
  readonly code: string;
  readonly message: string;
  readonly issues?: ReadonlyArray<ValidationIssue>;
  readonly details?: unknown;
  readonly hint?: string;
  readonly path?: string;
}

/** The fields a successful command adds next to `ok` and `command` in its JSON output. */
export type CommandResult = object;

/** What a command prints for people once it succeeds. */
export interface Summary {
  readonly title: string;
  readonly lines?: ReadonlyArray<string>;
  readonly warnings?: ReadonlyArray<string>;
}

/** Top-level fields a failed command adds next to `error` in its JSON output. */
export interface FailureData {
  readonly checks?: ReadonlyArray<DoctorCheck>;
}

/** Exit code for runtime, validation, build, and doctor failures. */
export const FailureExitCode = 1;
/** Exit code for invalid command lines, matching Crust's parse and validation errors. */
export const UsageExitCode = 2;

/** A command failure with its JSON payload and exit code, rendered once by the error hook. */
export class CommandFailure extends Error {
  readonly _tag = 'CommandFailure';
  readonly payload: ErrorPayload;
  readonly exitCode: number;
  /** Extra top-level fields for the JSON output, such as the doctor's checks. */
  readonly data: FailureData;

  constructor(payload: ErrorPayload, options: { exitCode?: number; data?: FailureData } = {}) {
    super(payload.message);
    this.name = 'CommandFailure';
    this.payload = payload;
    this.exitCode = options.exitCode ?? FailureExitCode;
    this.data = options.data ?? {};
  }
}

/** Fails a command because of how it was invoked. */
export function usageError(message: string, hint?: string) {
  return new CommandFailure(
    { tag: 'UsageError', code: 'usage', message, ...(hint !== undefined && { hint }) },
    { exitCode: UsageExitCode },
  );
}

/**
 * Prints one command's progress and result in one of three modes: a single JSON object on stdout,
 * Clack output on a terminal, or plain lines otherwise.
 */
export function createReporter(io: InvocationIO, command: string, isJson: boolean) {
  const isTerminal = !isJson && io.stdout.isTTY;

  return {
    isJson,
    isTerminal,

    /** Runs a core action, showing a spinner on a terminal, and throws a {@link CommandFailure} if it fails. */
    async run<A>(label: string, effect: Effect.Effect<A, IconStudioError>) {
      const progress = isTerminal ? spinner() : undefined;
      progress?.start(label);
      const exit = await Effect.runPromiseExit(effect);
      if (Exit.isSuccess(exit)) {
        progress?.stop(label);
        return exit.value;
      }
      progress?.error(label);
      throw toFailure(Cause.squash(exit.cause));
    },

    /** Prints the command's result. */
    done<R extends CommandResult>(result: R, summary: Summary) {
      if (isJson) {
        io.stdout(JSON.stringify({ ok: true, command, ...result }));
        return;
      }
      const warnings = summary.warnings ?? [];
      if (isTerminal) {
        log.success(summary.title);
        if (summary.lines?.length) {
          log.message(summary.lines.join('\n'));
        }
        warnings.forEach((warning) => log.warn(warning));
        return;
      }
      io.stdout([summary.title, ...(summary.lines ?? [])].join('\n'));
      warnings.forEach((warning) => io.stderr(`warning: ${warning}`));
    },
  };
}

/** Prints a failure: as JSON on stdout with `--json`, otherwise as a message on stderr. */
export function renderFailure(io: InvocationIO, command: string, isJson: boolean, error: unknown) {
  const failure = toFailure(error);
  if (isJson) {
    io.stdout(JSON.stringify({ ok: false, command, ...failure.data, error: failure.payload }));
    return;
  }
  const payload = failure.payload;
  const issues = payload.issues ?? [];
  // Recipe and asset messages already join their issues, so list them one per line under a short headline instead.
  const headline =
    issues.length > 0 && payload.path !== undefined
      ? `${issues.length} problem(s) in ${payload.path}`
      : payload.message;
  const lines = [
    `error: ${headline}`,
    ...issues.map((issue) => `  - ${issue.path === payload.path ? '' : `${issue.path}: `}${issue.message}`),
    ...(payload.hint === undefined ? [] : [`hint: ${payload.hint}`]),
  ];
  io.stderr(lines.join('\n'));
}

/** Maps any thrown or failed value to a {@link CommandFailure}. */
export function toFailure(error: unknown): CommandFailure {
  if (isCommandFailure(error)) {
    return error;
  }
  if (error instanceof CrustError) {
    return new CommandFailure(
      { tag: 'UsageError', code: error.code.toLowerCase(), message: error.message, hint: 'Run with --help for usage' },
      { exitCode: UsageExitCode },
    );
  }
  if (isIconStudioError(error)) {
    return new CommandFailure(describeCoreError(error));
  }
  const message = error instanceof Error ? error.message : String(error);
  return new CommandFailure({ tag: 'InternalError', code: 'internal', message });
}

function isCommandFailure(error: unknown): error is CommandFailure {
  return Predicate.isTagged(error, 'CommandFailure');
}

const CoreErrorTags = new Set<string>([
  'RecipeError',
  'AssetError',
  'RenderError',
  'PackageError',
  'EnvironmentError',
  'IoError',
]);

function isIconStudioError(error: unknown): error is IconStudioError {
  return typeof error === 'object' && error !== null && '_tag' in error && CoreErrorTags.has(String(error._tag));
}

function describeCoreError(error: IconStudioError): ErrorPayload {
  switch (error._tag) {
    case 'RecipeError':
      return {
        tag: error._tag,
        code: 'invalid_recipe',
        message: error.message,
        issues: error.issues,
        ...(error.filePath !== undefined && { path: error.filePath }),
      };
    case 'AssetError':
      return {
        tag: error._tag,
        code: 'invalid_asset',
        message: error.message,
        issues: error.issues,
        path: error.assetPath,
      };
    case 'RenderError':
      return {
        tag: error._tag,
        code: error.code,
        message: error.message,
        ...(error.issues !== undefined && { issues: error.issues }),
        ...(error.details !== undefined && { details: error.details }),
      };
    case 'PackageError':
      return {
        tag: error._tag,
        code: 'package_failed',
        message: error.message,
        details: { target: error.target },
      };
    case 'EnvironmentError':
      return {
        tag: error._tag,
        code: 'missing_dependency',
        message: error.message,
        details: { dependency: error.dependency },
        ...(error.hint !== undefined && { hint: error.hint }),
      };
    case 'IoError':
      return { tag: error._tag, code: 'io_error', message: error.message, path: error.path };
  }
}
