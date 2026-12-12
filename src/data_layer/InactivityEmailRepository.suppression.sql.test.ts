import knexFactory from 'knex';

import { InactivityEmailRepository } from './InactivityEmailRepository';

const LATEST_EVENT_FOR = (emailColumn: string) =>
  `(select se.event_type from suppression_events as se where se.email_hash = encode(sha256(convert_to(lower(trim(${emailColumn})), 'UTF8')), 'hex') order by se.event_at desc limit 1)`;

const HARD_TYPES = `('bounce', 'dropped', 'spamreport', 'blocked')`;

describe('InactivityEmailRepository suppression SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new InactivityEmailRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('leaves accounts whose latest suppression event is a hard one out of the warning batch, before the limit', () => {
    const sql = repository.buildUsersToNotifyQuery(500).toString();
    const predicate = `coalesce(${LATEST_EVENT_FOR('users.email')}, '') not in ${HARD_TYPES}`;

    expect(sql).toContain(predicate);
    expect(sql.indexOf(predicate)).toBeLessThan(sql.lastIndexOf('limit 500'));
  });

  it('takes only accounts whose latest suppression event is a hard one as dead-address candidates, before the limit', () => {
    const sql = repository.buildDeadAddressCandidatesQuery(100).toString();
    const predicate = `${LATEST_EVENT_FOR('u.email')} in ${HARD_TYPES}`;

    expect(sql).toContain(predicate);
    expect(sql.indexOf(predicate)).toBeLessThan(
      sql.indexOf('order by "u"."id"')
    );
    expect(sql.endsWith('order by "u"."id" asc limit 100')).toBe(true);
  });
});
