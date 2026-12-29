import { describe, expect, it } from 'vitest';

import enErrors from '../../../lib/i18n/locales/en/errors.json';
import { classifyError } from './getErrorMessage';

function taggedNotionError(status: number, url: string, message: string) {
  return Object.assign(new Error(message), { status, method: 'GET', url });
}

describe('classifyError for Notion requests it leaves to their own copy', () => {
  it.each([
    [
      'a missing Notion page',
      taggedNotionError(
        404,
        '/api/notion/page/x',
        'Resource not found: GET /api/notion/page/x status: 404 Not Found'
      ),
      enErrors.messages.notionPageNotFound,
    ],
    [
      'an expired 2anki session on the page list',
      taggedNotionError(401, '/api/notion/top-level-pages', 'Unauthorized'),
      enErrors.messages.sessionExpired,
    ],
  ])('shows %s its own copy', (_case, error, copy) => {
    expect(classifyError(error)).toEqual({
      title: copy.title,
      detail: copy.detail,
      actionLink: { text: copy.action, to: expect.any(String) },
    });
  });
});
