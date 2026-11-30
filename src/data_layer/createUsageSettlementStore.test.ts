import knex, { type Knex } from 'knex';
import {
  buildAccountSettlementLock,
  createUsageSettlementStore,
} from './createUsageSettlementStore';

describe('createUsageSettlementStore', () => {
  it('locks one account, in the two-key namespace, until the transaction ends', () => {
    const { sql, bindings } = buildAccountSettlementLock(
      knex({ client: 'pg' }),
      42
    ).toSQL();

    expect(sql).toBe('select pg_advisory_xact_lock(?, ?)');
    expect(bindings).toEqual([21011, 42]);
  });

  it('takes the lock before the settlement reads or writes anything', async () => {
    const steps: string[] = [];
    const trx = Object.assign(() => undefined, {
      raw: (sql: string, bindings: unknown[]) => {
        steps.push(`${sql} ${JSON.stringify(bindings)}`);
        return Promise.resolve();
      },
    });
    const database = {
      transaction: async (run: (t: unknown) => Promise<void>) => run(trx),
    } as unknown as Knex;

    await createUsageSettlementStore(database).withAccountLock(42, async () => {
      steps.push('settle');
    });

    expect(steps).toEqual([
      'select pg_advisory_xact_lock(?, ?) [21011,42]',
      'settle',
    ]);
  });
});
