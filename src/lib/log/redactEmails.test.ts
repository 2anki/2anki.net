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

  it('only starts a local part at the start of a run, so long blobs are scanned once', () => {
    const input = `${'x'.repeat(100)}@example.com`;

    expect(redactEmails(input)).toBe(input);
  });
});
