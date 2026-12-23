import type { Knex } from 'knex';

export interface CheckoutRecoveryLookup {
  recoveryUrl: string | null;
  recoveryUrlExpiresAt: Date | null;
}

export interface IAbandonedCheckoutRecoveryRepository {
  getRecoveryByToken(token: string): Promise<CheckoutRecoveryLookup | null>;
}

interface AbandonedCheckoutRecoveryRow {
  token: string | null;
  recovery_url: string | null;
  recovery_url_expires_at: Date | string | null;
}

// Nothing writes this table any more: the abandoned-checkout email is retired.
// The rows still answer /checkout/resume links in emails already delivered.
export class AbandonedCheckoutRecoveryRepository implements IAbandonedCheckoutRecoveryRepository {
  private readonly table = 'abandoned_checkout_recovery_emails';

  constructor(private readonly database: Knex) {}

  async getRecoveryByToken(
    token: string
  ): Promise<CheckoutRecoveryLookup | null> {
    const row = await this.database<AbandonedCheckoutRecoveryRow>(this.table)
      .where('token', token)
      .first();
    if (row == null) {
      return null;
    }
    return {
      recoveryUrl: row.recovery_url ?? null,
      recoveryUrlExpiresAt:
        row.recovery_url_expires_at == null
          ? null
          : new Date(row.recovery_url_expires_at),
    };
  }
}

export default AbandonedCheckoutRecoveryRepository;
