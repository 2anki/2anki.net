import express from 'express';
import type { SendAiGiftReminderUseCase } from '../usecases/ops/SendAiGiftReminderUseCase';

class OpsAiGiftReminderController {
  constructor(private readonly useCase: SendAiGiftReminderUseCase) {}

  async send(req: express.Request, res: express.Response) {
    const dryRun = req.query.dryRun !== 'false';
    const opsEmail = res.locals.email;
    try {
      const result = await this.useCase.execute({
        dryRun,
        previewTo: typeof opsEmail === 'string' ? opsEmail : null,
      });
      res.status(200).json(result);
    } catch (error) {
      console.error('[ops] AI gift reminder failed', error);
      res
        .status(500)
        .json({ message: 'Could not run the AI gift reminder job.' });
    }
  }
}

export default OpsAiGiftReminderController;
