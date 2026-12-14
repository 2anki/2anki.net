import {
  isDatabaseConnectionFault,
  withoutQueryText,
} from './isDatabaseConnectionFault';

const QUERY = `select * from "users" where "email" = 'reader@example.com' limit 1`;

describe('isDatabaseConnectionFault', () => {
  it.each([
    'Connection terminated unexpectedly',
    'select 1 - Connection terminated unexpectedly',
    'select 1 - Connection terminated due to connection timeout',
    `${QUERY} - read ECONNRESET`,
    `${QUERY} - write ECONNRESET`,
  ])('treats %s as a database fault', (message) => {
    expect(isDatabaseConnectionFault(message)).toBe(true);
  });

  it.each([
    'read ECONNRESET',
    'write ECONNRESET',
    'aborted',
    'Connection terminated unexpectedly while reading your notes',
  ])('does not treat %s as a database fault', (message) => {
    expect(isDatabaseConnectionFault(message)).toBe(false);
  });
});

describe('withoutQueryText', () => {
  it.each([
    [`${QUERY} - read ECONNRESET`, 'read ECONNRESET'],
    [`${QUERY} - write ECONNRESET`, 'write ECONNRESET'],
    [
      `${QUERY} - Connection terminated due to connection timeout`,
      'Connection terminated due to connection timeout',
    ],
  ])('keeps only the fault of %s', (message, fault) => {
    const err = Object.assign(new Error(message), {
      code: 'ECONNRESET',
      errno: -104,
    });

    const loggable = withoutQueryText(err);

    expect(loggable.message).toBe(fault);
    expect(loggable.stack?.startsWith(`Error: ${fault}\n`)).toBe(true);
    expect(loggable.stack).toContain('    at ');
    expect(loggable.stack).not.toContain('reader@example.com');
    expect(loggable).toMatchObject({ code: 'ECONNRESET', errno: -104 });
  });

  it('keeps the fault when the query spans several lines', () => {
    const err = new Error(
      `select *\nfrom "users"\nwhere "email" = 'reader@example.com' - write ECONNRESET`
    );

    const loggable = withoutQueryText(err);

    expect(loggable.stack).not.toContain('reader@example.com');
    expect(loggable.stack).toContain('Error: write ECONNRESET');
  });

  it('leaves the original error untouched', () => {
    const message = `${QUERY} - write ECONNRESET`;
    const err = new Error(message);

    withoutQueryText(err);

    expect(err.message).toBe(message);
  });

  it('returns any other error as it is', () => {
    const err = new Error('conversion broke');

    expect(withoutQueryText(err)).toBe(err);
  });
});
