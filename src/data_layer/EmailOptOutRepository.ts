import type { Knex } from 'knex';

export interface IEmailOptOutRepository {
  isOptedOut(emailHash: string): Promise<boolean>;
  optOut(emailHash: string): Promise<void>;
  optIn(emailHash: string): Promise<void>;
}

export class EmailOptOutRepository implements IEmailOptOutRepository {
  private readonly table = 'email_opt_outs';

  constructor(private readonly database: Knex) {}

  async isOptedOut(emailHash: string): Promise<boolean> {
    const row = await this.database(this.table)
      .where('email_hash', emailHash)
      .first();
    return row != null;
  }

  async optOut(emailHash: string): Promise<void> {
    await this.database(this.table)
      .insert({ email_hash: emailHash })
      .onConflict('email_hash')
      .ignore();
  }

  async optIn(emailHash: string): Promise<void> {
    await this.database(this.table).where('email_hash', emailHash).delete();
  }
}

export class InMemoryEmailOptOutRepository implements IEmailOptOutRepository {
  private readonly hashes = new Set<string>();

  async isOptedOut(emailHash: string): Promise<boolean> {
    return this.hashes.has(emailHash);
  }

  async optOut(emailHash: string): Promise<void> {
    this.hashes.add(emailHash);
  }

  async optIn(emailHash: string): Promise<void> {
    this.hashes.delete(emailHash);
  }
}

export default EmailOptOutRepository;
