import knexLib, { Knex } from 'knex';
import { vi } from 'vitest';

import { PersistStripeSessionUseCase } from './PersistStripeSessionUseCase';

const BUYER_ID = 5;

describe('PersistStripeSessionUseCase for a one-time purchase', () => {
  let db: Knex;

  beforeEach(async () => {
    db = knexLib({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.schema.createTable('subscriptions', (t) => {
      t.increments('id');
      t.string('email').unique();
      t.boolean('active');
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('answers true for the buyer own paid credit-pack or pass session and saves no plan', async () => {
    const subscriptionsRetrieve = vi.fn();
    const customersRetrieve = vi.fn();
    const useCase = new PersistStripeSessionUseCase(
      {
        checkout: {
          sessions: {
            retrieve: vi.fn().mockResolvedValue({
              id: 'cs_pack',
              payment_status: 'paid',
              subscription: null,
              metadata: { user_id: String(BUYER_ID) },
            }),
          },
        },
        subscriptions: { retrieve: subscriptionsRetrieve },
        customers: { retrieve: customersRetrieve },
      } as never,
      db
    );

    const answer = await useCase.execute('cs_pack', BUYER_ID);

    expect(answer).toBe(true);
    expect(subscriptionsRetrieve).not.toHaveBeenCalled();
    expect(customersRetrieve).not.toHaveBeenCalled();
    expect(await db('subscriptions').count({ n: '*' })).toEqual([{ n: 0 }]);
  });
});
