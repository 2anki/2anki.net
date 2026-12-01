import express from 'express';
import { DismissPitchUseCase } from '../usecases/pitches/DismissPitchUseCase';
import { ShouldShowProducerPromptUseCase } from '../usecases/pitches/ShouldShowProducerPromptUseCase';
import {
  PITCH_PLACEMENTS,
  type PitchPlacement,
} from '../data_layer/PitchDismissalsRepository';

export class PitchController {
  constructor(
    private readonly dismissPitchUseCase: DismissPitchUseCase,
    private readonly shouldShowUseCase: ShouldShowProducerPromptUseCase
  ) {}

  async dismiss(req: express.Request, res: express.Response): Promise<void> {
    const userId: string = res.locals.owner;
    const { placement } = req.body as { placement?: unknown };

    if (
      typeof placement !== 'string' ||
      !PITCH_PLACEMENTS.includes(placement as PitchPlacement)
    ) {
      res.status(400).json({ message: 'Invalid placement' });
      return;
    }

    await this.dismissPitchUseCase.execute(userId, placement as PitchPlacement);
    res.status(204).end();
  }

  async producerPromptEligibility(
    _req: express.Request,
    res: express.Response
  ): Promise<void> {
    const userId: string = res.locals.owner;
    const result = await this.shouldShowUseCase.execute(userId);
    res.json(result);
  }
}
