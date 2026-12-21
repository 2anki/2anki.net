import fs from 'node:fs';
import path from 'node:path';
import { vi } from 'vitest';

import { clearSchedulerTimers } from '../../lib/scheduling/timerRegistry';
import { INTERRUPTED_JOB_SWEEP_DELAY_MS } from './scheduleInterruptedJobSweep';
import { scheduleInterruptedNotionJobResume } from './scheduleInterruptedNotionJobResume';

const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('scheduleInterruptedNotionJobResume', () => {
  const execute = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T10:00:00.000Z'));
    execute
      .mockReset()
      .mockResolvedValue({ resumed: 0, refused: 0, expired: 0 });
  });

  afterEach(() => {
    clearSchedulerTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('waits out the old process drain, the same delay as the interrupted-job sweep', () => {
    scheduleInterruptedNotionJobResume({ execute });

    vi.advanceTimersByTime(INTERRUPTED_JOB_SWEEP_DELAY_MS - 1);
    expect(execute).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(new Date('2026-12-21T10:10:00.000Z'));
  });

  it('runs once, not on a repeating timer', () => {
    scheduleInterruptedNotionJobResume({ execute });

    vi.advanceTimersByTime(INTERRUPTED_JOB_SWEEP_DELAY_MS * 5);

    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not run when the process shuts down first', () => {
    scheduleInterruptedNotionJobResume({ execute });

    clearSchedulerTimers();
    vi.advanceTimersByTime(INTERRUPTED_JOB_SWEEP_DELAY_MS);

    expect(execute).not.toHaveBeenCalled();
  });

  it('logs a failed pass instead of crashing the process', async () => {
    const error = new Error('db down');
    execute.mockRejectedValueOnce(error);
    const logged = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    scheduleInterruptedNotionJobResume({ execute });
    await vi.advanceTimersByTimeAsync(INTERRUPTED_JOB_SWEEP_DELAY_MS);

    expect(logged).toHaveBeenCalledWith(
      '[jobs/resume] Resuming Notion jobs interrupted by a restart failed',
      error
    );
  });

  it('server.ts schedules the resume once, right after the interrupted-job sweep', () => {
    const source = fs.readFileSync(
      path.join(REPO_ROOT, 'src/server.ts'),
      'utf8'
    );
    const sweepIndex = source.indexOf(
      'scheduleInterruptedJobSweep(new JobRepository'
    );
    const resumeIndex = source.indexOf('scheduleInterruptedNotionJobResume(');
    const setupIndex = source.indexOf('await setupDatabase(database);');

    expect(
      source.match(/scheduleInterruptedNotionJobResume\(/g) ?? []
    ).toHaveLength(1);
    expect(sweepIndex).toBeGreaterThan(-1);
    expect(resumeIndex).toBeGreaterThan(sweepIndex);
    expect(resumeIndex).toBeLessThan(setupIndex);
  });
});
