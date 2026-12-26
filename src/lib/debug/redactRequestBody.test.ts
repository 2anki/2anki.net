import {
  redactRequestBody,
  redactRequestQuery,
  redactSavedRequestBody,
} from './redactRequestBody';

const SAMPLE = 'sample-value';

describe('redactRequestBody', () => {
  it.each([
    'credential',
    'password',
    'newPassword',
    'googleDriveAuth',
    '2anki_pass_token',
    'reset_token',
    'token',
    'api_key',
    'clientSecret',
    'ankify_session_url:12',
  ])('hides %s', (field) => {
    expect(redactRequestBody({ [field]: SAMPLE, deck: 'Biology' })).toEqual({
      [field]: '[redacted]',
      deck: 'Biology',
    });
  });

  it('hides a secret nested in an object or an array', () => {
    expect(
      redactRequestBody({
        settings: { credential: SAMPLE, deck: 'Biology' },
        files: [{ token: SAMPLE }],
      })
    ).toEqual({
      settings: { credential: '[redacted]', deck: 'Biology' },
      files: [{ token: '[redacted]' }],
    });
  });

  const SID_PWD_VARIANT_KEYS = [
    'sid2',
    'sids',
    'userSIDs',
    'USERSID',
    'user_sid2',
    'pwd1',
    'PWDs',
    'usersid',
    'pwdHint',
  ];

  it.each(SID_PWD_VARIANT_KEYS)(
    'hides the %s session id or password variant at the top level, nested and in an array',
    (field) => {
      expect(
        redactRequestBody({
          [field]: SAMPLE,
          settings: { [field]: SAMPLE, deck: 'Biology' },
          files: [{ [field]: SAMPLE }],
        })
      ).toEqual({
        [field]: '[redacted]',
        settings: { [field]: '[redacted]', deck: 'Biology' },
        files: [{ [field]: '[redacted]' }],
      });
    }
  );

  it.each(SID_PWD_VARIANT_KEYS.map((field) => `user[${field}]`))(
    'hides the bracketed %s key',
    (field) => {
      expect(redactRequestBody({ [field]: SAMPLE, deck: 'Biology' })).toEqual({
        [field]: '[redacted]',
        deck: 'Biology',
      });
    }
  );

  it.each([
    'side',
    'sides',
    'consider',
    'inside',
    'sidebar',
    'residual',
    'sidekick',
    'subsidy',
    'insider',
    'pwdx',
    'user[sidebar]',
  ])('keeps the ordinary word %s readable', (field) => {
    const body = { [field]: 'left', settings: { [field]: 'left' } };

    expect(redactRequestBody(body)).toEqual(body);
  });

  it.each([
    'SIDHash',
    'SIDValue',
    'PWDHash',
    'sidToken',
    'pwdHash',
    'pwdLength',
    'xsrfValue',
    'sessionIdHash',
    'sid2hash',
    'password_hint_shown',
    '\uff53\uff49\uff44',
    '\uff33\uff29\uff24\uff28\uff41\uff53\uff48',
    '\uff50\uff41\uff53\uff53word',
    'user[SIDHash]',
    'SIDsHash',
    'SIDId',
    'SId',
    'userSId',
    'SIds',
    'SIdHash',
    'PWd',
    'userPWd',
    'PWdHash',
    'token\u0301',
    'key\u0301',
    'secret\u030C',
    'cookie\u0301',
    'pass\u0323word',
    'SIDEbar',
  ])('hides the compound or lookalike key %s', (field) => {
    expect(redactRequestBody({ [field]: SAMPLE, deck: 'Biology' })).toEqual({
      [field]: '[redacted]',
      deck: 'Biology',
    });
  });

  it.each([
    'side',
    'inside',
    'considered',
    'consider',
    'residence',
    'sidebar',
    'Considered',
    'INSIDE',
    'RESIDENCE',
    'side2',
    '\uff53\uff49\uff44\uff45',
  ])('keeps the compound-split near miss %s readable', (field) => {
    const body = { [field]: 'left', settings: { [field]: 'left' } };

    expect(redactRequestBody(body)).toEqual(body);
  });

  it('leaves the original body alone', () => {
    const body = { credential: SAMPLE };

    redactRequestBody(body);

    expect(body.credential).toBe(SAMPLE);
  });

  it('hides a password in JSON carried inside a string field of a saved body', () => {
    const saved = redactSavedRequestBody({
      deck: 'Biology',
      payload: JSON.stringify({ password: SAMPLE, page: 2 }),
    });

    expect(JSON.parse(saved)).toEqual({
      deck: 'Biology',
      payload: '{"password":"<redacted>","page":2}',
    });
  });

  it('hides a password encoded in a query return address', () => {
    const query = redactRequestQuery({
      redirect: `%2Fupload%26password%3D${SAMPLE}`,
    });

    expect(query).toBe('{"redirect":"%2Fupload%26password%3D<redacted>"}');
  });

  it.each([[null], [undefined], ['text'], [[1, 2]]])(
    'passes %j through',
    (body) => {
      expect(redactRequestBody(body)).toEqual(body);
    }
  );
});
