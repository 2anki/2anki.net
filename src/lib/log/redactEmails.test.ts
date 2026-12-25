import { redactEmails } from './redactEmails';

describe('redactEmails', () => {
  it.each([
    ['where "email" = \'reader@example.com\'', 'where "email" = \'<email>\''],
    [
      'Key (email)=(first.last+anki@mail.example.co.uk) already exists.',
      'Key (email)=(<email>) already exists.',
    ],
    ['a@b.io and c_d@e-f.org', '<email> and <email>'],
  ])('replaces the address in %s', (input, expected) => {
    expect(redactEmails(input)).toBe(expected);
  });

  it.each([
    'loaded stripe@20.1.0',
    'https://<redacted>@example.com/path',
    'mention @alemayhu in the thread',
  ])('keeps %s', (input) => {
    expect(redactEmails(input)).toBe(input);
  });

  it('redacts an address whose local part is longer than 64 characters', () => {
    expect(redactEmails(`${'x'.repeat(100)}@example.com`)).toBe('<email>');
  });

  it('redacts an address behind a percent-encoded prefix longer than 64 characters', () => {
    const prefix = `https%3A%2F%2F${'a'.repeat(80)}.example.org%2Fcallback%3Fstate%3D`;

    expect(redactEmails(`redirect=${prefix}user@example.com end`)).toBe(
      'redirect=<email> end'
    );
  });

  it('redacts the whole local part when it has non-ASCII letters', () => {
    expect(redactEmails('owner ünïcode@example.com left')).toBe(
      'owner <email> left'
    );
  });

  it('leaves a long run with no address unchanged', () => {
    const input = 'a'.repeat(4 * 1024 * 1024);

    expect(redactEmails(input)).toBe(input);
  });
});
