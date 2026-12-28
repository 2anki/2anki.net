import type { Request, Response } from 'express';

import type { CheckAccountDeletionProofUseCase } from '../usecases/users/CheckAccountDeletionProofUseCase';
import type { SendAccountDeletionCodeUseCase } from '../usecases/users/SendAccountDeletionCodeUseCase';

export class AccountDeletionProofController {
  constructor(
    private readonly check: Pick<CheckAccountDeletionProofUseCase, 'methodFor'>,
    private readonly sendCode: Pick<SendAccountDeletionCodeUseCase, 'execute'>
  ) {}

  async proofMethod(_req: Request, res: Response) {
    const method = await this.check.methodFor(Number(res.locals.owner));
    res.status(200).json({ method });
  }

  async requestCode(_req: Request, res: Response) {
    const outcome = await this.sendCode.execute(Number(res.locals.owner));
    if (outcome.ok) {
      console.info('account.delete_code', { outcome: 'sent' });
      res.status(200).json({ sent: true });
      return;
    }
    console.info('account.delete_code', { outcome: outcome.reason });
    if (outcome.reason === 'rate_limited') {
      res.status(429).json({ code: 'rate_limited' });
      return;
    }
    if (outcome.reason === 'email_unreachable') {
      res.status(422).json({ code: 'email_unreachable' });
      return;
    }
    if (outcome.reason === 'send_failed') {
      res.status(502).json({ code: 'send_failed' });
      return;
    }
    res.status(404).json({ code: 'no_account' });
  }
}
