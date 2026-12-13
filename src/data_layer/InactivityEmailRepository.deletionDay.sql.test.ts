import knexFactory from 'knex';

import { InactivityEmailRepository } from './InactivityEmailRepository';

describe('InactivityEmailRepository deletion day SQL', () => {
  const pg = knexFactory({ client: 'pg' });
  const repository = new InactivityEmailRepository(pg);

  afterAll(async () => {
    await pg.destroy();
  });

  it('waits until the named UTC day has ended in UTC-12 before deleting', () => {
    const sql = repository.buildUsersToDeleteQuery(100).toString();

    expect(sql).toContain("ie.sent_at < now() - interval '15 days 12 hours'");
    expect(sql).not.toContain("(14 || ' days')");
  });

  it('records a warning and reads back the sent_at the deletion counts from', () => {
    const sql = repository.buildRecordSendQuery(7, 'tok-7').toString();

    expect(sql).toBe(
      'insert into "inactivity_emails" ("token", "user_id") values (\'tok-7\', 7) returning "sent_at"'
    );
  });
});
