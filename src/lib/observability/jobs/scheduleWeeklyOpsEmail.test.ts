import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import type { WeeklyOpsEmailOutcome } from '../../../usecases/ops/SendWeeklyOpsEmailUseCase';
import {
  scheduleWeeklyOpsEmail,
  WEEKLY_OPS_EMAIL_INTERVAL_MS,
  weeklyOpsEmailEnabled,
} from './scheduleWeeklyOpsEmail';

const BOOT = new Date('2026-12-07T06:30:00.000Z');

describe('scheduleWeeklyOpsEmail', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BOOT);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('checks on boot and then every hour, logging the week and the rule it sent, no figures', async () => {
    const execute = vi
      .fn<(now: Date) => Promise<WeeklyOpsEmailOutcome>>()
      .mockResolvedValueOnce({
        status: 'sent',
        week: '2026-11-30',
        rule: 'pass_sales',
      })
      .mockResolvedValue({ status: 'already_sent', week: '2026-11-30' });
    const log = vi.fn();

    const handle = scheduleWeeklyOpsEmail({ execute }, { log });
    await vi.advanceTimersByTimeAsync(0);

    expect(execute).toHaveBeenCalledWith(BOOT);
    expect(log).toHaveBeenCalledWith(
      '[weekly-ops] sent week=2026-11-30 rule=pass_sales'
    );

    await vi.advanceTimersByTimeAsync(WEEKLY_OPS_EMAIL_INTERVAL_MS);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
    clearInterval(handle);
  });

  it('logs a failed provider call by error code, and says the week will not be retried', async () => {
    const execute = vi
      .fn<(now: Date) => Promise<WeeklyOpsEmailOutcome>>()
      .mockResolvedValue({
        status: 'send_failed',
        week: '2026-11-30',
        error: 'ResponseError',
      });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const handle = scheduleWeeklyOpsEmail({ execute }, { log: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);

    expect(errorSpy).toHaveBeenCalledWith(
      '[weekly-ops] send_failed week=2026-11-30 error="ResponseError" claim kept, not retried this week'
    );
    clearInterval(handle);
    errorSpy.mockRestore();
  });

  it('keeps the interval alive when a tick throws, logging the error class but not its message', async () => {
    const execute = vi
      .fn<(now: Date) => Promise<WeeklyOpsEmailOutcome>>()
      .mockRejectedValueOnce(
        new TypeError("select * from events where week = '2026-11-30'")
      )
      .mockResolvedValue({ status: 'already_sent', week: '2026-11-30' });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const handle = scheduleWeeklyOpsEmail({ execute }, { log: vi.fn() });
    await vi.advanceTimersByTimeAsync(WEEKLY_OPS_EMAIL_INTERVAL_MS);

    expect(errorSpy).toHaveBeenCalledWith(
      '[weekly-ops] tick failed: TypeError'
    );
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(2);
    clearInterval(handle);
    errorSpy.mockRestore();
  });
});

describe('weeklyOpsEmailEnabled', () => {
  it.each([
    [{ NODE_ENV: 'production' }, true],
    [{ NODE_ENV: 'production', INSTANCE_ID: 'singapore' }, false],
    [{ NODE_ENV: 'development' }, false],
    [{ NODE_ENV: 'test' }, false],
    [{}, false],
  ])('%j is %s', (env, expected) => {
    expect(weeklyOpsEmailEnabled(env)).toBe(expected);
  });

  it('server.ts schedules the weekly ops email only behind the gate', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../../../server.ts'),
      'utf8'
    );
    const calls = source.match(/scheduleWeeklyOpsEmail\(/g) ?? [];
    expect(calls).toHaveLength(1);
    const guardIndex = source.indexOf(
      'if (weeklyOpsEmailEnabled(process.env)) {'
    );
    const callIndex = source.indexOf('scheduleWeeklyOpsEmail(');
    expect(guardIndex).toBeGreaterThan(-1);
    expect(callIndex).toBeGreaterThan(guardIndex);
    expect(source.slice(guardIndex, callIndex)).not.toContain('}');
  });
});
