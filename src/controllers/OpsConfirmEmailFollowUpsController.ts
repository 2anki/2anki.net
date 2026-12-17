import express from 'express';
import type { SendConfirmEmailFollowUpsUseCase } from '../usecases/ops/SendConfirmEmailFollowUpsUseCase';

class OpsConfirmEmailFollowUpsController {
  constructor(private readonly useCase: SendConfirmEmailFollowUpsUseCase) {}

  async send(req: express.Request, res: express.Response) {
    const dryRun = req.query.dryRun !== 'false';
    try {
      const result = await this.useCase.execute(dryRun);
      res.status(200).json(result);
    } catch (error) {
      console.error('[ops] confirm email follow-ups failed', error);
      res
        .status(500)
        .json({ message: 'Could not run the confirm email follow-up.' });
    }
  }
}

export default OpsConfirmEmailFollowUpsController;
