import type { IEmailOptOutRepository } from '../../data_layer/EmailOptOutRepository';
import type { IEmailPreferencesRepository } from '../../data_layer/EmailPreferencesRepository';
import type { IUnsubscribeRecipientRepository } from '../../data_layer/UnsubscribeRecipientRepository';
import { emailHash } from '../../lib/emailHash';

export type UnsubscribeOutcome =
  | { status: 'unsubscribed'; hasAccount: boolean; language: string | null }
  | { status: 'invalid' };

export class UnsubscribeByTokenUseCase {
  constructor(
    private readonly recipients: IUnsubscribeRecipientRepository,
    private readonly optOuts: IEmailOptOutRepository,
    private readonly preferences: IEmailPreferencesRepository
  ) {}

  async execute(token: string): Promise<UnsubscribeOutcome> {
    const trimmed = token.trim();
    if (trimmed.length === 0) {
      return { status: 'invalid' };
    }
    const recipient = await this.recipients.findByToken(trimmed);
    if (recipient == null) {
      return { status: 'invalid' };
    }
    await this.optOuts.optOut(emailHash(recipient.email));
    if (recipient.userId != null) {
      await this.preferences.optOut(recipient.userId);
    }
    return {
      status: 'unsubscribed',
      hasAccount: recipient.userId != null,
      language: recipient.language,
    };
  }
}
