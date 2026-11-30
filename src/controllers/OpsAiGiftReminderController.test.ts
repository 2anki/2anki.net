import { vi } from 'vitest';
import type express from 'express';

import OpsAiGiftReminderController from './OpsAiGiftReminderController';
import type { SendAiGiftReminderUseCase } from '../usecases/ops/SendAiGiftReminderUseCase';

const run = async (
  query: Record<string, string>,
  locals: Record<string, unknown> = { email: 'ops@example.com' },
  execute = vi.fn().mockResolvedValue({ count: 3, dryRun: true })
) => {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  await new OpsAiGiftReminderController({
    execute,
  } as unknown as SendAiGiftReminderUseCase).send(
    { query } as unknown as express.Request,
    { status, locals } as unknown as express.Response
  );
  return { execute, status, json };
};

describe('OpsAiGiftReminderController', () => {
  it('only counts and previews for the signed-in ops account unless told otherwise', async () => {
    const { execute, json } = await run({});

    expect(execute).toHaveBeenCalledWith({
      dryRun: true,
      previewTo: 'ops@example.com',
    });
    expect(json).toHaveBeenCalledWith({ count: 3, dryRun: true });
  });

  it('sends only on an explicit dryRun=false', async () => {
    const { execute } = await run({ dryRun: 'false' });

    expect(execute).toHaveBeenCalledWith({
      dryRun: false,
      previewTo: 'ops@example.com',
    });
  });

  it('keeps any other dryRun value a count', async () => {
    const { execute } = await run({ dryRun: 'no' });

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ dryRun: true })
    );
  });

  it('answers 500 with a generic message when the job throws', async () => {
    const execute = vi.fn().mockRejectedValue(new Error('db gone'));
    const { status, json } = await run({}, undefined, execute);

    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      message: 'Could not run the AI gift reminder job.',
    });
  });
});
