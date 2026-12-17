import { defineCommand } from 'crustjs';
import { runDoctor } from '@icon-studio/core';
import type { CheckStatus } from '@icon-studio/core';

import { JsonFlag } from '#flags';
import { CommandFailure, createReporter } from '#output';

const StatusLabels: Readonly<Record<CheckStatus, string>> = { pass: 'ok', warn: 'warn', fail: 'FAIL', skip: 'skip' };

export const DoctorCommand = defineCommand(
  'doctor',
  { description: 'Check Node, sharp, the Liquid Glass engine, and optional tools' },
  (cmd) =>
    cmd.flags({ ...JsonFlag }).action(async ({ flags, ...io }) => {
      const reporter = createReporter(io, 'doctor', flags.json === true);
      const report = await reporter.run('Checking the environment', runDoctor());
      const failed = report.checks.filter((check) => check.status === 'fail');
      if (failed.length > 0) {
        const labels = failed.map((check) => check.label).join(', ');
        throw new CommandFailure(
          {
            tag: 'DoctorError',
            code: 'doctor_failed',
            message: `${failed.length} check(s) failed: ${labels}`,
            issues: failed.map((check) => ({ path: check.id, message: check.detail })),
            ...(failed[0]?.remediation !== undefined && { hint: failed[0].remediation }),
          },
          { data: { checks: report.checks } },
        );
      }
      reporter.done(
        { checks: report.checks },
        {
          title: 'Environment is ready',
          lines: report.checks.map(
            (check) =>
              `[${StatusLabels[check.status]}] ${check.label}: ${check.detail}${check.remediation ? ` (${check.remediation})` : ''}`,
          ),
        },
      );
    }),
);
