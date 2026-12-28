import type { IAccountDeletionCodeRepository } from '../../data_layer/AccountDeletionCodeRepository';
import type UsersRepository from '../../data_layer/UsersRepository';
import type { UsersId } from '../../data_layer/public/Users';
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
    const issued = await this.codesRepo.countIssuedSince(
      userId,
      new Date(now.getTime() - ISSUE_WINDOW_MS)
    );
    if (issued >= MAX_CODES_PER_WINDOW) {
      return { ok: false, reason: 'rate_limited' };
    }

    const code = this.newCode();
    await this.codesRepo.expireLiveCodes(userId, now);
    await this.codesRepo.insert({
      user_id: userId as UsersId,
      code_hash: accountDeletionCodeHash(userId, code),
      expires_at: new Date(now.getTime() + ACCOUNT_DELETION_CODE_TTL_MS),
      created_at: now,
    });
    await this.emailService.sendAccountDeletionCodeEmail(user.email, code);
    return { ok: true };
  }
}
