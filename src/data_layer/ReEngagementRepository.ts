import type { Knex } from 'knex';

export interface IReEngagementRepository {
  findByToken(token: string): Promise<{ id: number; userId: number } | null>;
}

interface EmailRow {
  id: number;
  user_id: number;
}

export class ReEngagementRepository implements IReEngagementRepository {
  private readonly emailsTable = 're_engagement_emails';

  constructor(private readonly database: Knex) {}

  async findByToken(
    token: string
  ): Promise<{ id: number; userId: number } | null> {
    const reEngagementRow = await this.database<EmailRow>(this.emailsTable)
      .select('id', 'user_id')
      .where('token', token)
      .first();
    if (reEngagementRow != null) {
      return { id: reEngagementRow.id, userId: reEngagementRow.user_id };
    }

    const inactivityRow = await this.database<EmailRow>('inactivity_emails')
      .select('id', 'user_id')
      .where('token', token)
      .first();
    if (inactivityRow != null) {
      return { id: inactivityRow.id, userId: inactivityRow.user_id };
    }

    const priceLockInRow = await this.database<EmailRow>('price_lock_in_emails')
      .select('id', 'user_id')
      .where('token', token)
      .first();
    if (priceLockInRow != null) {
      return { id: priceLockInRow.id, userId: priceLockInRow.user_id };
    }

    const abandonedRow = await this.database(
      'abandoned_checkout_recovery_emails'
    )
      .select('users.id as user_id')
      .join(
        'users',
        'users.email',
        'abandoned_checkout_recovery_emails.user_email'
      )
      .where('abandoned_checkout_recovery_emails.token', token)
      .first<{ user_id: number }>();
    if (abandonedRow != null) {
      return { id: abandonedRow.user_id, userId: abandonedRow.user_id };
    }

    const passWinbackRow = await this.database<EmailRow>(
      'pass_winback_notifications'
    )
      .select('id', 'user_id')
      .where('token', token)
      .first();
    if (passWinbackRow == null) {
      return null;
    }
    return { id: passWinbackRow.id, userId: passWinbackRow.user_id };
  }
}

export default ReEngagementRepository;
