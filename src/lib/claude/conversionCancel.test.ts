import { vi } from 'vitest';
import {
  AiCreditsExhaustedError,
  ConversionCancelledError,
  withAiBudget,
} from './aiSpendGuard';
import { runCancellableConversion } from './conversionCancel';

function claudeCall() {
  return vi.fn(async () => 'cards');
}

afterEach(() => vi.restoreAllMocks());

describe('a metered Claude call inside a cancellable conversion', () => {
  it('runs when the job is still there', async () => {
    const call = claudeCall();

    const result = await runCancellableConversion(
      { jobRowId: null, cancelled: async () => false },
      () => withAiBudget(null, call)
    );

    expect(result).toBe('cards');
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('is not made once the job was cancelled, stopping like a credit trip so the finished part is kept', async () => {
    const call = claudeCall();

    const error = await runCancellableConversion(
      { jobRowId: null, cancelled: async () => true },
      () => withAiBudget(null, call)
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConversionCancelledError);
    expect(error).toBeInstanceOf(AiCreditsExhaustedError);
    expect(call).not.toHaveBeenCalled();
  });

  it('reads the job once per call until it sees the cancel, then stops reading', async () => {
    const reads: boolean[] = [false, true];
    const cancelled = vi.fn(async () => reads.shift() ?? false);
    const call = claudeCall();

    await runCancellableConversion({ jobRowId: null, cancelled }, async () => {
      await withAiBudget(null, call);
      await withAiBudget(null, call).catch(() => undefined);
      await withAiBudget(null, call).catch(() => undefined);
    });

    expect(call).toHaveBeenCalledTimes(1);
    expect(cancelled).toHaveBeenCalledTimes(2);
  });

  it('logs the cancel once for the job, naming it by its job number', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    await runCancellableConversion(
      { jobRowId: 31, cancelled: async () => true },
      async () => {
        await withAiBudget(null, claudeCall()).catch(() => undefined);
        await withAiBudget(null, claudeCall()).catch(() => undefined);
      }
    );

    const cancelLines = info.mock.calls.filter(
      ([line]) =>
        line === '[conversion-cancel] job cancelled, no further AI calls'
    );
    expect(cancelLines).toEqual([
      ['[conversion-cancel] job cancelled, no further AI calls', { job: 31 }],
    ]);
  });

  it('runs the call when the job cannot be read, so a database blip never stops a conversion', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const call = claudeCall();

    const result = await runCancellableConversion(
      {
        jobRowId: 32,
        cancelled: async () => {
          throw new Error('connection refused');
        },
      },
      () => withAiBudget(null, call)
    );

    expect(result).toBe('cards');
    expect(call).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[conversion-cancel] could not read the job, continuing',
      { job: 32, name: 'Error' }
    );
  });

  it('keeps conversions apart: a cancel of one job does not stop another running at the same time', async () => {
    const kept = claudeCall();
    const stopped = claudeCall();

    const [keptResult, stoppedResult] = await Promise.allSettled([
      runCancellableConversion(
        { jobRowId: null, cancelled: async () => false },
        () => withAiBudget(null, kept)
      ),
      runCancellableConversion(
        { jobRowId: null, cancelled: async () => true },
        () => withAiBudget(null, stopped)
      ),
    ]);

    expect(keptResult).toEqual({ status: 'fulfilled', value: 'cards' });
    expect(stoppedResult.status).toBe('rejected');
    expect(stopped).not.toHaveBeenCalled();
  });
});

describe('a metered Claude call outside any conversion job', () => {
  it('runs without reading any job, as chat, photo and sync uploads do', async () => {
    const call = claudeCall();

    await expect(withAiBudget(null, call)).resolves.toBe('cards');
    expect(call).toHaveBeenCalledTimes(1);
  });
});
