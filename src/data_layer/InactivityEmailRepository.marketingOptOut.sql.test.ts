import knexFactory from 'knex';

import { InactivityEmailRepository } from './InactivityEmailRepository';

const HARD_TYPES = `('bounce', 'dropped', 'spamreport', 'blocked')`;

describe('InactivityEmailRepository marketing opt-out SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new InactivityEmailRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('warns an inactive account that opted out of marketing, since the warning is an account notice', () => {
    const sql = repository.buildUsersToNotifyQuery(500).toString();

    expect(sql).not.toContain('marketing_opt_out');
    expect(sql).not.toContain('email_preferences');
  });

  it('still keeps hard-suppressed addresses out of the warning batch', () => {
    const sql = repository.buildUsersToNotifyQuery(500).toString();

    expect(sql).toContain(`not in ${HARD_TYPES}`);
  });

  it('deletes a warned account after the grace period whatever its marketing opt-out says', () => {
    const sql = repository.buildUsersToDeleteQuery(100).toString();

    expect(sql).not.toContain('marketing_opt_out');
    expect(sql).not.toContain('email_preferences');
    expect(sql).toContain(`ie.sent_at < now() - (14 || ' days')::interval`);
  });
});
