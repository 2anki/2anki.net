import { afterEach, describe, expect, it, vi } from 'vitest';

import enErrors from '../../../lib/i18n/locales/en/errors.json';
import { Backend } from '../../../lib/backend/Backend';
import { getPreviewBatch } from '../../../lib/backend/getPreviewBatch';
import { classifyError } from './getErrorMessage';

function stubFetch(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        })
    )
  );
}

async function failureOf(request: () => Promise<unknown>) {
  try {
    await request();
  } catch (error) {
    return error;
  }
  throw new Error('expected the request to fail');
}

const NOTION_DOWN = {
  code: 'notion_unavailable',
  message: 'Upstream said: 503 Service Unavailable from api.notion.com',
};
const SERVER_ERROR = { message: 'TypeError: cannot read properties of null' };

const REQUESTS = [
  ['the page preview', () => getPreviewBatch('x')],
  [
    'the Notion connection lookup',
    () => new Backend().getNotionConnectionInfo(),
  ],
] as const;

describe('classifyError for other Notion GET requests', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(REQUESTS)(
    'shows the outage copy when %s fails with notion_unavailable',
    async (_request, request) => {
      stubFetch(503, NOTION_DOWN);

      const shown = classifyError(await failureOf(request));

      expect(shown.title).toBe(enErrors.upload.notion_unavailable.title);
      expect(shown.detail).toBe(enErrors.upload.notion_unavailable.detail);
    }
  );

  it.each([
    [
      'the page preview',
      () => getPreviewBatch('x'),
      enErrors.messages.notionRequestFailed,
    ],
    [
      'the Notion connection lookup',
      () => new Backend().getNotionConnectionInfo(),
      enErrors.messages.notionConnectionLookupFailed,
    ],
  ])(
    'shows its own copy, not the server text, when %s fails with a 500',
    async (_request, request, copy) => {
      stubFetch(500, SERVER_ERROR);

      const shown = classifyError(await failureOf(request));

      expect(shown).toEqual({ title: copy.title, detail: copy.detail });
      expect(JSON.stringify(shown)).not.toContain('/api/');
    }
  );
});
