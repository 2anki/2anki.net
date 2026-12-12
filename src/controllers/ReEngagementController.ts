import { Request, Response } from 'express';

import type { IReEngagementRepository } from '../data_layer/ReEngagementRepository';
import { SubmitReEngagementFeedbackUseCase } from '../usecases/SubmitReEngagementFeedbackUseCase';

export class ReEngagementController {
  private readonly submitUseCase: SubmitReEngagementFeedbackUseCase;

  constructor(private readonly repo: IReEngagementRepository) {
    this.submitUseCase = new SubmitReEngagementFeedbackUseCase(repo);
  }

  redirectSurveyLink(res: Response): void {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    res.redirect(302, `${domain}/upload`);
  }

  async submitFeedback(req: Request, res: Response): Promise<void> {
    const { token, stoppedReason, contentType, comment } = req.body;

    if (typeof token !== 'string' || token.trim().length === 0) {
      res.status(400).json({ message: 'token is required.' });
      return;
    }
    if (
      typeof stoppedReason !== 'string' ||
      stoppedReason.trim().length === 0
    ) {
      res.status(400).json({ message: 'stoppedReason is required.' });
      return;
    }
    if (typeof contentType !== 'string' || contentType.trim().length === 0) {
      res.status(400).json({ message: 'contentType is required.' });
      return;
    }

    try {
      await this.submitUseCase.execute({
        token: token.trim(),
        stoppedReason: stoppedReason.trim().slice(0, 64),
        contentType: contentType.trim().slice(0, 64),
        comment:
          typeof comment === 'string' && comment.trim().length > 0
            ? comment.trim()
            : null,
      });
    } catch {
      res.status(404).json({ message: 'Survey link not found.' });
      return;
    }

    res.status(200).json({ message: 'Thank you for your feedback!' });
  }
}
