import knex, { type Knex } from 'knex';
import { vi } from 'vitest';
import type { AiCreditBalanceReaders } from '../lib/claude/aiCredits/balance';
import { writeAiUsageRow } from '../lib/claude/aiCredits/settleUsageOnBoughtCredits';
import type { EventRow } from './EventsRepository';
import {
  buildAccountSettlementLock,
  buildSettlementTimeouts,
  createUsageSettlementStore,
} from './createUsageSettlementStore';

const NOW = new Date('2026-06-10T12:00:00.000Z');

const subscriberReaders = (
  label: string,
  steps: string[]
): AiCreditBalanceReaders => ({
  getPlanInputs: async () => {
    steps.push(`${label}: plan`);
    return {
      passes: [],
      subscriptions: [
        {
          periodStart: new Date('2026-06-01T00:00:00.000Z'),
          periodEnd: new Date('2026-07-01T00:00:00.000Z'),
          unitAmount: 799,
        },
      ],
      patreon: false,
      ankifyAccess: false,
    };
  },
  sumActiveCredits: async () => 250,
  activeGrantsLeft: async () => {
    steps.push(`${label}: grants`);
    return [{ id: 1, expiresAt: new Date('2026-08-01'), creditsLeft: 250 }];
  },
  activeGrantWindow: async () => null,
  userCostSince: async () => 0,
  userCostSplitSince: async () => {
    steps.push(`${label}: spend`);
    return { costUsd: 2.8, boughtCredits: 0 };
  },
});

function throwingReaders(steps: string[]): AiCreditBalanceReaders {
  const refuse = async (): Promise<never> => {
    steps.push('pool read inside the settlement');
    throw new Error('read outside the transaction');
  };
  return {
    ...subscriberReaders('pool', steps),
    getPlanInputs: refuse,
    userCostSplitSince: refuse,
  };
}

function fakeDatabase() {
  const steps: string[] = [];
  const inserted: { via: string; rows: EventRow[] }[] = [];
  const handle = (via: string) =>
    Object.assign(
      () => ({
        insert: async (rows: EventRow[]) => {
          inserted.push({ via, rows });
        },
      }),
      {
        raw: (sql: string, bindings: unknown[] = []) => {
          steps.push(`${via}: ${sql} ${JSON.stringify(bindings)}`);
          return Promise.resolve();
        },
      }
    );
  const trx = handle('trx');
  const database = Object.assign(handle('pool'), {
    transaction: async (run: (t: unknown) => Promise<void>) => run(trx),
  });
  return {
    database: database as unknown as Knex,
    trx: trx as unknown as Knex,
    steps,
    inserted,
  };
}

describe('createUsageSettlementStore', () => {
  it('locks one account, in the two-key namespace, until the transaction ends', () => {
    const { sql, bindings } = buildAccountSettlementLock(
      knex({ client: 'pg' }),
      42
    ).toSQL();

    expect(sql).toBe('select pg_advisory_xact_lock(?, ?)');
    expect(bindings).toEqual([21011, 42]);
  });

  it('bounds the lock wait and every statement for this transaction only', () => {
    expect(
      buildSettlementTimeouts(knex({ client: 'pg' })).map((raw) =>
        raw.toString()
      )
    ).toEqual([
      "set local lock_timeout = '2s'",
      "set local statement_timeout = '5s'",
    ]);
  });

  it('sets the timeouts and takes the lock before the settlement reads anything', async () => {
    const fake = fakeDatabase();
    const store = createUsageSettlementStore(fake.database, (handle) =>
      handle === fake.trx
        ? subscriberReaders('trx', fake.steps)
        : throwingReaders(fake.steps)
    );

    await writeAiUsageRow(
      {
        name: 'ai_usage_recorded',
        user_id: 42,
        props: { surface: 'conversion', cost_usd: 0.6 },
        created_at: NOW,
      },
      store,
      () => NOW
    );

    expect(fake.steps).toEqual([
      'pool: grants',
      "trx: set local lock_timeout = '2s' []",
      "trx: set local statement_timeout = '5s' []",
      'trx: select pg_advisory_xact_lock(?, ?) [21011,42]',
      'trx: plan',
      'trx: grants',
      'trx: spend',
    ]);
  });

  it('reads and inserts the split on the transaction, never the pool', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = fakeDatabase();
    const store = createUsageSettlementStore(fake.database, (handle) =>
      handle === fake.trx
        ? subscriberReaders('trx', fake.steps)
        : throwingReaders(fake.steps)
    );

    await writeAiUsageRow(
      {
        name: 'ai_usage_recorded',
        user_id: 42,
        props: { surface: 'conversion', cost_usd: 0.6 },
        created_at: NOW,
      },
      store,
      () => NOW
    );

    expect(fake.steps).not.toContain('pool read inside the settlement');
    expect(fake.inserted).toEqual([
      {
        via: 'trx',
        rows: [
          {
            name: 'ai_usage_recorded',
            user_id: 42,
            props: {
              surface: 'conversion',
              cost_usd: 0.6,
              bought_credits: 40,
              bought_credit_grants: { '1': 40 },
            },
            created_at: NOW,
          },
        ],
      },
    ]);
    vi.restoreAllMocks();
  });
});
