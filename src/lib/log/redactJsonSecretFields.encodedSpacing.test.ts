import { redactJsonSecretFields } from './redactJsonSecretFields';

describe('redactJsonSecretFields with encoded spacing', () => {
  it.each([
    [
      'a percent-encoded space',
      '/x?state=%7B%22password%22%3A%20%22hunter2x%22%7D',
      '/x?state=%7B%22password%22%3A%20%22<redacted>%22%7D',
    ],
    [
      'a plus-encoded space',
      '/x?state=%7B%22password%22%3A+%22hunter2x%22%7D',
      '/x?state=%7B%22password%22%3A+%22<redacted>%22%7D',
    ],
    [
      'a space encoded twice on both sides of the colon',
      '/x?state=%257B%2522token%2522%2520%253A%2520%2522hunter2x%2522%257D',
      '/x?state=%257B%2522token%2522%2520%253A%2520%2522<redacted>%2522%257D',
    ],
  ])('masks a value after %s', (_shape, text, redacted) => {
    expect(redactJsonSecretFields(text)).toBe(redacted);
  });

  it.each([
    ['encoded spaces', `%22password%22${'%20'.repeat(100_000)}`],
    ['plus signs', `%22password%22%3A${'+'.repeat(100_000)}`],
    ['deep space escapes', `%22secret%22%${'25'.repeat(100_000)}20`],
  ])('completes on a hostile run of %s', (_shape, text) => {
    expect(redactJsonSecretFields(text)).toBe(text);
  });
});
