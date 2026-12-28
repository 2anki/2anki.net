import type { IAccountDeletionCodeRepository } from '../../data_layer/AccountDeletionCodeRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { IEmailService } from '../../services/EmailService/EmailService';
import {
  accountDeletionCodeHash,
  newAccountDeletionCode,
} from './accountDeletionCode';

export const ACCOUNT_DELETION_CODE_TTL_MS = 10 * 60 * 1000;
const ISSUE_WINDOW_MS = 15 * 60 * 1000;
const MAX_CODES_PER_WINDOW = 3;

export type SendAccountDeletionCodeOutcome =
  | { ok: true }
  | { ok: false; reason: 'rate_limited' | 'no_account' };

export class SendAccountDeletionCodeUseCase {
  constructor(
    private readonly usersRepo: Pick<UsersRepository, 'getById'>,
    private readonly codesRepo: IAccountDeletionCodeRepository,
    private readonly emailService: Pick<
      IEmailService,
      'sendAccountDeletionCodeEmail'
    >,
    private readonly newCode: () => string = newAccountDeletionCode
  ) {}

  async execute(userId: number): Promise<SendAccountDeletionCodeOutcome> {
    const user = await this.usersRepo.getById(String(userId));
    if (user == null || typeof user.email !== 'string') {
      return { ok: false, reason: 'no_account' };
    }

    const now = new Date();
    const code = this.newCode();
    const outcome = await this.codesRepo.issueCode({
      userId,
      codeHash: accountDeletionCodeHash(userId, code),
      now,
      expiresAt: new Date(now.getTime() + ACCOUNT_DELETION_CODE_TTL_MS),
      windowStart: new Date(now.getTime() - ISSUE_WINDOW_MS),
      maxPerWindow: MAX_CODES_PER_WINDOW,
    });
    if (outcome === 'rate_limited') {
      return { ok: false, reason: 'rate_limited' };
    }
    await this.emailService.sendAccountDeletionCodeEmail(user.email, code);
    return { ok: true };
  }
}
