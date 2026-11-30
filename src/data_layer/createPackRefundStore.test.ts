import type { Knex } from 'knex';
import type { AiCreditBalanceReaders } from '../lib/claude/aiCredits/balance';
import knex from 'knex';
import {
  buildStatementLimit,
  createPackRefundStore,
} from './createPackRefundStore';

function fakeDatabase() {
  const steps: string[] = [];
  const handle = (via: string) =>
    Object.assign(
      (table: string) => {
        steps.push(`${via}: query ${table}`);
        return {
          select: () => ({
            where: () => ({
              where: () => ({ first: async () => undefined }),
            }),
          }),
        };
      },
      {
        raw: (sql: string, bindings: unknown[] = []) => {
          steps.push(`${via}: ${sql} ${JSON.stringify(bindings)}`);
          return Promise.resolve();
        },
      }
    );
  const trx = handle('trx');
  const database = Object.assign(handle('pool'), {
    transaction: async <T>(run: (t: unknown) => Promise<T>) => run(trx),
  });
  return {
    database: database as unknown as Knex,
    trx: trx as unknown as Knex,
    steps,
  };
}

describe('createPackRefundStore', () => {
  it('caps the statements left at whole milliseconds, never below one', () => {
    const pg = knex({ client: 'pg' });
    expect(buildStatementLimit(pg, 2345.9).toString()).toBe(
      'set local statement_timeout = 2345'
    );
    expect(buildStatementLimit(pg, -5).toString()).toBe(
      'set local statement_timeout = 1'
    );
  });

  it('bounds the transaction and takes the account lock before running', async () => {
    const fake = fakeDatabase();
    const store = createPackRefundStore(
      fake.database,
      () => ({}) as AiCreditBalanceReaders
    );

    await store.withAccountLock(42, async () => {
      fake.steps.push('run');
    });

    expect(fake.steps).toEqual([
      "trx: set local lock_timeout = '2s' []",
      "trx: set local statement_timeout = '5s' []",
      'trx: select pg_advisory_xact_lock(?, ?) [21011,42]',
      'run',
    ]);
  });

  it('hands the run readers and grants bound to the transaction', async () => {
    const fake = fakeDatabase();
    const readersFor: Knex[] = [];
    const store = createPackRefundStore(fake.database, (handle) => {
      readersFor.push(handle);
      return {} as AiCreditBalanceReaders;
    });

    await store.withAccountLock(42, async (scope) => {
      await scope.grants.findPackGrantById(9);
    });

    expect(readersFor).toEqual([fake.trx]);
    expect(fake.steps).toContain('trx: query ai_credit_grants');
    expect(fake.steps).not.toContain('pool: query ai_credit_grants');
  });
});
