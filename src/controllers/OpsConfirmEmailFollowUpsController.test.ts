import { vi } from 'vitest';
import type express from 'express';

import OpsConfirmEmailFollowUpsController from './OpsConfirmEmailFollowUpsController';
import type { SendConfirmEmailFollowUpsUseCase } from '../usecases/ops/SendConfirmEmailFollowUpsUseCase';

const run = async (query: Record<string, string>, execute = vi.fn()) => {
  execute.mockResolvedValue({ count: 3, dryRun: true });
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  await new OpsConfirmEmailFollowUpsController({
    execute,
  } as unknown as SendConfirmEmailFollowUpsUseCase).send(
    { query } as unknown as express.Request,
    { status } as unknown as express.Response
  );
  return { execute, status, json };
};

describe('OpsConfirmEmailFollowUpsController', () => {
  it('only counts unless told otherwise', async () => {
    const { execute, json } = await run({});

    expect(execute).toHaveBeenCalledWith(true);
    expect(json).toHaveBeenCalledWith({ count: 3, dryRun: true });
  });

  it('sends only on an explicit dryRun=false', async () => {
    const { execute } = await run({ dryRun: 'false' });

    expect(execute).toHaveBeenCalledWith(false);
  });

  it('keeps any other dryRun value a count', async () => {
    const { execute } = await run({ dryRun: 'no' });

    expect(execute).toHaveBeenCalledWith(true);
  });
});

describe('OpsConfirmEmailFollowUpsController on a failed run', () => {
  it('answers 500 with a plain message and no error detail', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const json = vi.fn();
    const status = vi.fn().mockReturnValue({ json });

    await new OpsConfirmEmailFollowUpsController({
      execute: vi.fn().mockRejectedValue(new Error('relation missing')),
    } as unknown as SendConfirmEmailFollowUpsUseCase).send(
      { query: {} } as unknown as express.Request,
      { status } as unknown as express.Response
    );

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      message: 'Could not run the confirm email follow-up.',
    });
  });
});
