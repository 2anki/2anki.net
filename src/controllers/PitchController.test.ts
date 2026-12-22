import { vi, type Mock } from 'vitest';
import type express from 'express';
import { PitchController } from './PitchController';
import { DismissPitchUseCase } from '../usecases/pitches/DismissPitchUseCase';
import { ShouldShowProducerPromptUseCase } from '../usecases/pitches/ShouldShowProducerPromptUseCase';

const makeController = (dismissed: boolean) => {
  const dismissals = {
    findActiveDismissal: vi
      .fn()
      .mockResolvedValue(dismissed ? { id: 1 } : undefined),
    upsertDismissal: vi.fn(),
  };
  return new PitchController(
    new DismissPitchUseCase(dismissals),
    new ShouldShowProducerPromptUseCase(dismissals)
  );
};

const makeRes = () =>
  ({
    locals: { owner: '42' },
    json: vi.fn(),
  }) as unknown as express.Response & {
    json: Mock;
  };

describe('PitchController.producerPromptEligibility', () => {
  it.each([
    [false, true],
    [true, false],
  ])(
    'answers only the producer prompt flag (dismissed: %s)',
    async (dismissed, shown) => {
      const res = makeRes();

      await makeController(dismissed).producerPromptEligibility(
        { query: { objectId: 'page-a', jobType: 'page' } } as never,
        res
      );

      expect(res.json).toHaveBeenCalledWith({ producerPrompt: shown });
    }
  );
});

describe('PitchController.dismiss', () => {
  const makeDismissal = () => {
    const dismissals = {
      findActiveDismissal: vi.fn(),
      upsertDismissal: vi.fn().mockResolvedValue(undefined),
    };
    const controller = new PitchController(
      new DismissPitchUseCase(dismissals),
      new ShouldShowProducerPromptUseCase(dismissals)
    );
    const res = {
      locals: { owner: '42' },
      status: vi.fn(),
      json: vi.fn(),
      end: vi.fn(),
    };
    res.status.mockReturnValue(res);
    return { controller, dismissals, res };
  };

  it('records a producer prompt dismissal and answers 204', async () => {
    const { controller, dismissals, res } = makeDismissal();

    await controller.dismiss(
      { body: { placement: 'producer_prompt' } } as express.Request,
      res as unknown as express.Response
    );

    expect(res.status).toHaveBeenCalledWith(204);
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(dismissals.upsertDismissal).toHaveBeenCalledWith(
      '42',
      'producer_prompt'
    );
  });

  it.each(['convert_success', 'account_banner', 'post_download_nudge'])(
    'refuses the retired %s placement with 400 and records nothing',
    async (placement) => {
      const { controller, dismissals, res } = makeDismissal();

      await controller.dismiss(
        { body: { placement } } as express.Request,
        res as unknown as express.Response
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: 'Invalid placement' });
      expect(dismissals.upsertDismissal).not.toHaveBeenCalled();
    }
  );
});
