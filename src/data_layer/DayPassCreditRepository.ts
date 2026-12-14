import type { Knex } from 'knex';

const TABLE = 'day_pass_credits';

export class DayPassCreditRepository {
  constructor(private readonly database: Knex) {}

  buildMarkRedeemedQuery(sessionId: string, redeemedAt: Date) {
    return this.database(TABLE)
      .update({ redeemed_at: redeemedAt })
      .where('checkout_session_id', sessionId)
      .whereNull('redeemed_at');
  }

  async markRedeemedBySession(
    sessionId: string,
    redeemedAt: Date
  ): Promise<boolean> {
    const updated = await this.buildMarkRedeemedQuery(sessionId, redeemedAt);
    return Number(updated) > 0;
  }
}

export default DayPassCreditRepository;
