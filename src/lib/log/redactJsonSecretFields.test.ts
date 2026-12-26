import { redactJsonSecretFields } from './redactJsonSecretFields';

const FAKE_SECRET = 'fAkE0sEcReT1aB2cD3eF4gH5iJ6kL7mN8oP9qR0sT';

describe('redactJsonSecretFields', () => {
  it.each([
    [
      'a password field',
      `{"email_ok":true,"password":"${FAKE_SECRET}"}`,
      '{"email_ok":true,"password":"<redacted>"}',
    ],
    [
      'a token field with spaces around the colon',
      `{"token" : "${FAKE_SECRET}", "page": 2}`,
      '{"token" : "<redacted>", "page": 2}',
    ],
    [
      'a secret field named in camel case',
      `{"clientSecret":"${FAKE_SECRET}"}`,
      '{"clientSecret":"<redacted>"}',
    ],
    [
      'a password field in JSON inside a JSON string',
      `{"body":"{\\"password\\":\\"${FAKE_SECRET}\\",\\"deck\\":\\"Biology\\"}"}`,
      '{"body":"{\\"password\\":\\"<redacted>\\",\\"deck\\":\\"Biology\\"}"}',
    ],
    [
      'a token field escaped twice',
      `"{\\"payload\\":\\"{\\\\\\"access_token\\\\\\":\\\\\\"${FAKE_SECRET}\\\\\\"}\\"}"`,
      '"{\\"payload\\":\\"{\\\\\\"access_token\\\\\\":\\\\\\"<redacted>\\\\\\"}\\"}"',
    ],
    [
      'a secret field in percent-encoded JSON',
      `/x?state=%7B%22secret%22%3A%22${FAKE_SECRET}%22%7D`,
      '/x?state=%7B%22secret%22%3A%22<redacted>%22%7D',
    ],
    [
      'a password field in JSON percent-encoded twice',
      `/x?state=%257B%2522password%2522%253A%2522${FAKE_SECRET}%2522%257D`,
      '/x?state=%257B%2522password%2522%253A%2522<redacted>%2522%257D',
    ],
    [
      'an uppercase field name',
      `{"PASSWORD":"${FAKE_SECRET}"}`,
      '{"PASSWORD":"<redacted>"}',
    ],
  ])('masks the value of %s', (_shape, text, redacted) => {
    expect(redactJsonSecretFields(text)).toBe(redacted);
  });

  it.each([
    ['an ordinary JSON body', '{"deck":"Biology","cards":12,"tags":["a"]}'],
    ['a numeric token count', '{"input_tokens":1200,"output_tokens":40}'],
    ['a field that is already masked', '{"password":"[redacted]"}'],
    ['a field masked by another log redactor', '{"token":"<redacted>"}'],
    ['a sentence about passwords', 'The password you typed was too short'],
    ['an empty secret value', '{"password":""}'],
  ])('leaves %s byte for byte', (_shape, text) => {
    expect(redactJsonSecretFields(text)).toBe(text);
  });

  it('masks a value made of a long run of backslashes without stalling', () => {
    const text = `"password":"${'\\'.repeat(200_000)}`;

    expect(redactJsonSecretFields(text)).toBe('"password":"<redacted>');
  });

  it.each([
    ['field-name words', `"${'token'.repeat(100_000)}"`],
    ['escaped quotes after a field', `"password":"${'\\"'.repeat(100_000)}`],
    ['escaped quotes', `${'\\"password\\"'.repeat(20_000)}`],
    ['encoding depths', `%22password%22%3A%${'25'.repeat(100_000)}`],
  ])('leaves a long run of %s as it is without stalling', (_shape, text) => {
    expect(redactJsonSecretFields(text)).toBe(text);
  });
});
