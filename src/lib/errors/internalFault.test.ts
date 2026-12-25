import { APIError } from '@anthropic-ai/sdk/core/error';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

import {
  INTERNAL_FAULT_MESSAGE,
  clientSafeMessage,
  isProviderFault,
} from './internalFault';

const claudeOverloaded = () =>
  APIError.generate(
    529,
    {
      type: 'error',
      error: { type: 'overloaded_error', message: 'Overloaded' },
      request_id: 'req_011secret',
    },
    undefined,
    new Headers({ 'request-id': 'req_011secret' })
  );

const notionRestricted = () =>
  new APIResponseError({
    code: APIErrorCode.RestrictedResource,
    status: 403,
    message: 'Integration internal-shard-7 lacks access, request_id 9f1c',
    headers: {},
    rawBodyText: '',
    additional_data: undefined,
    request_id: '9f1c',
  });

describe('clientSafeMessage', () => {
  it.each([
    [
      'a Postgres error',
      Object.assign(new Error('relation "secret_table" does not exist'), {
        code: '42P01',
      }),
    ],
    [
      'a filesystem error',
      Object.assign(new Error("ENOENT: open '/srv/secret_table'"), {
        code: 'ENOENT',
        errno: -2,
      }),
    ],
    ['a Knex timeout', new Error('Knex: Timeout acquiring a connection')],
    ['a native TypeError', new TypeError("Cannot read 'secret_table'")],
    ['a Claude API error', claudeOverloaded()],
    [
      'a Claude API error rebuilt from a worker',
      Object.assign(new Error('429 org-secret'), { claudeApiError: true }),
    ],
    [
      'an AWS service error',
      Object.assign(new Error('Access Denied for secret_table'), {
        $fault: 'client',
        $metadata: { httpStatusCode: 403 },
      }),
    ],
    ['a Notion API error', notionRestricted()],
    ['a thrown string', 'relation "secret_table" does not exist'],
  ])('hides the text of %s behind the fallback', (_label, error) => {
    expect(clientSafeMessage(error)).toBe(INTERNAL_FAULT_MESSAGE);
    expect(clientSafeMessage(error, 'Could not load the deck.')).toBe(
      'Could not load the deck.'
    );
  });

  it('keeps the message of a deliberate error', () => {
    expect(clientSafeMessage(new Error('Deck not found.'))).toBe(
      'Deck not found.'
    );
  });
});

describe('isProviderFault', () => {
  it('counts a Notion API error as the provider speaking', () => {
    expect(isProviderFault(notionRestricted())).toBe(true);
  });

  it('does not count a deliberate error', () => {
    expect(isProviderFault(new Error('Deck not found.'))).toBe(false);
  });
});
