import { isDatabaseConnectionFault } from './isDatabaseConnectionFault';

describe('isDatabaseConnectionFault', () => {
  it.each([
    'Connection terminated unexpectedly',
    'select 1 - Connection terminated unexpectedly',
    'select 1 - Connection terminated due to connection timeout',
    `select * from "users" where "email" = 'reader@example.com' limit 1 - read ECONNRESET`,
  ])('treats %s as a database fault', (message) => {
    expect(isDatabaseConnectionFault(message)).toBe(true);
  });

  it.each([
    'read ECONNRESET',
    'aborted',
    'Connection terminated unexpectedly while reading your notes',
  ])('does not treat %s as a database fault', (message) => {
    expect(isDatabaseConnectionFault(message)).toBe(false);
  });
});
