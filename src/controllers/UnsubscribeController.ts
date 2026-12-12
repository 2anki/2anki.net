import { Request, Response } from 'express';

import type {
  UnsubscribeByTokenUseCase,
  UnsubscribeOutcome,
} from '../usecases/email/UnsubscribeByTokenUseCase';

type UnsubscribeVia = 'link' | 'one_click';

function tokenFrom(req: Request): string {
  const uid = req.query['uid'];
  return typeof uid === 'string' ? uid : '';
}

function logOutcome(outcome: UnsubscribeOutcome, via: UnsubscribeVia): void {
  if (outcome.status === 'unsubscribed') {
    console.info('email.unsubscribed', {
      via,
      has_account: outcome.hasAccount,
    });
  } else {
    console.info('email.unsubscribe.invalid_link', { via });
  }
}

function resultPage(outcome: UnsubscribeOutcome): string {
  if (outcome.status === 'invalid') {
    return '/unsubscribed?link=invalid';
  }
  if (outcome.language == null) {
    return '/unsubscribed';
  }
  return `/unsubscribed?lang=${encodeURIComponent(outcome.language)}`;
}

export class UnsubscribeController {
  constructor(private readonly unsubscribeUseCase: UnsubscribeByTokenUseCase) {}

  async openLink(req: Request, res: Response): Promise<void> {
    const outcome = await this.unsubscribeUseCase.execute(tokenFrom(req));
    logOutcome(outcome, 'link');
    const domain = process.env.DOMAIN ?? 'https://2anki.net';
    res.redirect(302, `${domain}${resultPage(outcome)}`);
  }

  async oneClick(req: Request, res: Response): Promise<void> {
    const outcome = await this.unsubscribeUseCase.execute(tokenFrom(req));
    logOutcome(outcome, 'one_click');
    res.sendStatus(outcome.status === 'unsubscribed' ? 200 : 404);
  }
}
