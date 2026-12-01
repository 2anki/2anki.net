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
