import knexFactory from 'knex';

import { AbandonedCheckoutRecoveryRepository } from './AbandonedCheckoutRecoveryRepository';

describe('AbandonedCheckoutRecoveryRepository release SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new AbandonedCheckoutRecoveryRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('gives back the claim on one checkout session', () => {
    expect(repository.buildReleaseSessionQuery('cs_1').toString()).toBe(
      `delete from "abandoned_checkout_recovery_emails" where "session_id" = 'cs_1'`
    );
  });
});
