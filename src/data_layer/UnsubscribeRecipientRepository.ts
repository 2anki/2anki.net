import type { Knex } from 'knex';

export interface UnsubscribeRecipient {
  userId: number | null;
  email: string;
  language: string | null;
}

export interface IUnsubscribeRecipientRepository {
  findByToken(token: string): Promise<UnsubscribeRecipient | null>;
}

const ACCOUNT_SEND_LOGS = [
  're_engagement_emails',
  'inactivity_emails',
  'price_lock_in_emails',
  'pass_winback_notifications',
] as const;

const CHECKOUT_SEND_LOG = 'abandoned_checkout_recovery_emails';

interface AccountRecipientRow {
  user_id: number;
  email: string;
  language: string | null;
}

interface CheckoutRecipientRow {
  user_email: string;
  user_id: number | null;
  language: string | null;
}

export class UnsubscribeRecipientRepository implements IUnsubscribeRecipientRepository {
  constructor(private readonly database: Knex) {}

  async findByToken(token: string): Promise<UnsubscribeRecipient | null> {
    for (const table of ACCOUNT_SEND_LOGS) {
      const row = await this.database(table)
        .join('users', 'users.id', `${table}.user_id`)
        .where(`${table}.token`, token)
        .select(
          `${table}.user_id as user_id`,
          'users.email as email',
          'users.language as language'
        )
        .first<AccountRecipientRow | undefined>();
      if (row != null) {
        return {
          userId: row.user_id,
          email: row.email,
          language: row.language ?? null,
        };
      }
    }

    const checkoutRow = await this.database(CHECKOUT_SEND_LOG)
      .leftJoin('users', 'users.email', `${CHECKOUT_SEND_LOG}.user_email`)
      .where(`${CHECKOUT_SEND_LOG}.token`, token)
      .select(
        `${CHECKOUT_SEND_LOG}.user_email as user_email`,
        'users.id as user_id',
        'users.language as language'
      )
      .first<CheckoutRecipientRow | undefined>();
    if (checkoutRow == null) {
      return null;
    }
    return {
      userId: checkoutRow.user_id ?? null,
      email: checkoutRow.user_email,
      language: checkoutRow.language ?? null,
    };
  }
}

export default UnsubscribeRecipientRepository;
