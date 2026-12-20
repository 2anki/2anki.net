import { vi } from 'vitest';

import type { WeeklyOpsEmailOutcome } from '../../../usecases/ops/SendWeeklyOpsEmailUseCase';
import {
  scheduleWeeklyOpsEmail,
  WEEKLY_OPS_EMAIL_INTERVAL_MS,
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

  it('checks on boot and then every hour, logging the week it sent', async () => {
    const execute = vi
      .fn<(now: Date) => Promise<WeeklyOpsEmailOutcome>>()
      .mockResolvedValueOnce({
        status: 'sent',
        week: '2026-11-30',
        nextStep: 'Pass sales: 4 (average 9).',
      })
      .mockResolvedValue({ status: 'already_sent', week: '2026-11-30' });
    const log = vi.fn();

    const handle = scheduleWeeklyOpsEmail({ execute }, { log });
    await vi.advanceTimersByTimeAsync(0);

    expect(execute).toHaveBeenCalledWith(BOOT);
    expect(log).toHaveBeenCalledWith(
      '[weekly-ops] sent week=2026-11-30 next_step="Pass sales: 4 (average 9)."'
    );

    await vi.advanceTimersByTimeAsync(WEEKLY_OPS_EMAIL_INTERVAL_MS);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
    clearInterval(handle);
  });

  it('keeps the interval alive when a send fails', async () => {
    const execute = vi
      .fn<(now: Date) => Promise<WeeklyOpsEmailOutcome>>()
      .mockRejectedValueOnce(new Error('sendgrid down'))
      .mockResolvedValue({ status: 'already_sent', week: '2026-11-30' });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const handle = scheduleWeeklyOpsEmail({ execute }, { log: vi.fn() });
    await vi.advanceTimersByTimeAsync(WEEKLY_OPS_EMAIL_INTERVAL_MS);

    expect(errorSpy).toHaveBeenCalledWith(
      '[weekly-ops] send failed:',
      expect.any(Error)
    );
    expect(execute).toHaveBeenCalledTimes(2);
    clearInterval(handle);
    errorSpy.mockRestore();
  });
});
