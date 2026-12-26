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
    [
      'escaped JSON percent-encoded once',
      `/x?state=%7B%5C%22password%5C%22%3A%5C%22${FAKE_SECRET}%5C%22%7D`,
      '/x?state=%7B%5C%22password%5C%22%3A%5C%22<redacted>%5C%22%7D',
    ],
    [
      'escaped JSON percent-encoded twice',
      `/x?state=%257B%255C%2522password%255C%2522%253A%255C%2522${FAKE_SECRET}%255C%2522%257D`,
      '/x?state=%257B%255C%2522password%255C%2522%253A%255C%2522<redacted>%255C%2522%257D',
    ],
  ])('masks a secret field in %s', (_shape, text, redacted) => {
    expect(redactJsonSecretFields(text)).toBe(redacted);
  });

  const quoteDepths: Array<[string, string, string]> = [
    ['a plain quote', '"', String.raw`\"`],
    ['an escaped quote', String.raw`\"`, String.raw`\\\"`],
    ['a quote escaped twice', String.raw`\\\"`, String.raw`\\\\\\\"`],
    ['a percent-encoded quote', '%22', '%5C%22'],
    ['a quote percent-encoded twice', '%2522', '%255C%2522'],
  ];

  it.each(quoteDepths)(
    'masks a secret that contains a deeper quote inside %s',
    (_depth, quote, deeperQuote) => {
      const text = `{${quote}password${quote}:${quote}ab${deeperQuote}cd${quote},${quote}deck${quote}:${quote}Biology${quote}}`;

      expect(redactJsonSecretFields(text)).toBe(
        `{${quote}password${quote}:${quote}<redacted>${quote},${quote}deck${quote}:${quote}Biology${quote}}`
      );
    }
  );

  it.each(quoteDepths)(
    'masks a secret that starts with a deeper quote inside %s',
    (_depth, quote, deeperQuote) => {
      const text = `{${quote}password${quote}:${quote}${deeperQuote}cd${quote}}`;

      expect(redactJsonSecretFields(text)).toBe(
        `{${quote}password${quote}:${quote}<redacted>${quote}}`
      );
    }
  );

  it('ends a value only at a quote escaped like its opening quote, not a deeper one ending the same way', () => {
    const text = String.raw`{\"password\":\"ab\\\"cd\"}`;

    expect(redactJsonSecretFields(text)).toBe(
      String.raw`{\"password\":\"<redacted>\"}`
    );
  });

  it.each(quoteDepths)(
    'masks an unterminated secret inside %s to the end of its line only',
    (_depth, quote, deeperQuote) => {
      const text = `{${quote}password${quote}:${quote}ab${deeperQuote}cd\n{"deck":"Biology"}\nnext line`;

      expect(redactJsonSecretFields(text)).toBe(
        `{${quote}password${quote}:${quote}<redacted>\n{"deck":"Biology"}\nnext line`
      );
    }
  );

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
    [
      'percent-encoded backslashes',
      `%22password%22%3A%22${'%5C'.repeat(50_000)}`,
      '%22password%22%3A%22<redacted>',
    ],
    [
      'escaped quotes deeper than the opening one',
      `\\"password\\":\\"${'\\\\\\"'.repeat(50_000)}`,
      '\\"password\\":\\"<redacted>',
    ],
    [
      'escaped quotes after a plain opening quote',
      `"password":"${'\\"'.repeat(100_000)}`,
      '"password":"<redacted>',
    ],
    [
      'unterminated secret fields',
      '"password":"x'.repeat(50_000),
      '"password":"<redacted>'.repeat(50_000),
    ],
    [
      'quotes encoded at the depth of a long opening quote',
      `%22password%22%3A%${'25'.repeat(50_000)}22${`%${'25'.repeat(50_000)}`.repeat(4)}`,
      `%22password%22%3A%${'25'.repeat(50_000)}22<redacted>`,
    ],
    [
      'escaped quotes percent-encoded deeper than the opening one',
      `%22password%22%3A%22${'%255C%2522'.repeat(50_000)}`,
      '%22password%22%3A%22<redacted>',
    ],
  ])(
    'masks a value made of a long run of %s without stalling',
    (_shape, text, redacted) => {
      expect(redactJsonSecretFields(text)).toBe(redacted);
    }
  );

  it.each([
    ['field-name words', `"${'token'.repeat(100_000)}"`],
    ['escaped quotes', `${'\\"password\\"'.repeat(20_000)}`],
    ['encoding depths', `%22password%22%3A%${'25'.repeat(100_000)}`],
    ['backslashes before no quote', `"password"${'\\'.repeat(50_000)}x`],
    ['percent-encoded backslashes', `${'%5C'.repeat(50_000)}password`],
    ['backslashes encoded twice', `${'%255C'.repeat(50_000)}password`],
    ['encoding depths of a backslash', `%${'25'.repeat(50_000)}5C`],
  ])('leaves a long run of %s as it is without stalling', (_shape, text) => {
    expect(redactJsonSecretFields(text)).toBe(text);
  });
});
