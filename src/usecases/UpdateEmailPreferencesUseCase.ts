import type { IEmailPreferencesRepository } from '../data_layer/EmailPreferencesRepository';
import type { IEmailOptOutRepository } from '../data_layer/EmailOptOutRepository';
import { emailHash } from '../lib/emailHash';

export interface AccountAddress {
  email: string;
  emailVerified: boolean;
}

export interface IAccountAddressRepository {
  getEmailAddressById(userId: number): Promise<AccountAddress | null>;
}

export interface UpdateEmailPreferencesInput {
  userId: number;
  marketingOptOut: boolean;
}

export class UpdateEmailPreferencesUseCase {
  constructor(
    private readonly repo: IEmailPreferencesRepository,
    private readonly optOuts: IEmailOptOutRepository,
    private readonly accounts: IAccountAddressRepository
  ) {}

  private async confirmedAddressHash(userId: number): Promise<string | null> {
    const address = await this.accounts.getEmailAddressById(userId);
    if (address?.emailVerified === true) {
      return emailHash(address.email);
    }
    return null;
  }

  async isOptedOut(userId: number): Promise<boolean> {
    if (await this.repo.isOptedOut(userId)) {
      return true;
    }
    const addressHash = await this.confirmedAddressHash(userId);
    if (addressHash == null) {
      return false;
    }
    return this.optOuts.isOptedOut(addressHash);
  }

  async execute(input: UpdateEmailPreferencesInput): Promise<void> {
    if (input.marketingOptOut) {
      await this.repo.optOut(input.userId);
      const address = await this.accounts.getEmailAddressById(input.userId);
      if (address != null) {
        await this.optOuts.optOut(emailHash(address.email));
      }
      return;
    }
    await this.repo.optIn(input.userId);
    const addressHash = await this.confirmedAddressHash(input.userId);
    if (addressHash != null) {
      await this.optOuts.optIn(addressHash);
    }
  }
}
