import { Response } from 'express';

export class ReEngagementController {
  redirectSurveyLink(res: Response): void {
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    res.redirect(302, `${domain}/upload`);
  }
}
