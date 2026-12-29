import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import ruErrors from '../i18n/locales/ru/errors.json';
import { classifyError } from '../../components/errors/helpers/getErrorMessage';
import { Backend } from './Backend';

const NOTION_CALLS = [
  ['search', (backend: Backend) => backend.search('biology')],
  ['the page list', (backend: Backend) => backend.searchTopLevelPages('')],
  [
    'the database preview',
    (backend: Backend) => backend.getDatabasePreview('a'.repeat(32)),
  ],
] as const;

function stubNotionFailure(status: number, body: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/favorite') {
        return new Response('[]', { status: 200 });
      }
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    })
  );
}

async function failureOf(call: (backend: Backend) => Promise<unknown>) {
  try {
    await call(new Backend());
  } catch (error) {
    return classifyError(error);
  }
  throw new Error('expected the Notion call to fail');
}

describe('Notion outage and error screens in Russian', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await i18n.changeLanguage('ru');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  it.each(NOTION_CALLS)(
    'shows the Russian outage copy when Notion is down during %s',
    async (_screen, call) => {
      stubNotionFailure(503, {
        code: 'notion_unavailable',
        message: 'Notion is having trouble right now. Try again in a minute.',
      });

      expect(await failureOf(call)).toEqual({
        title: ruErrors.upload.notion_unavailable.title,
        detail: ruErrors.upload.notion_unavailable.detail,
      });
    }
  );

  it.each(NOTION_CALLS)(
    'shows the Russian rate-limit copy when Notion throttles %s',
    async (_screen, call) => {
      stubNotionFailure(429, {
        code: 'notion_rate_limit',
        message:
          'Notion is rate-limiting us right now. Wait a minute and convert again.',
      });

      expect(await failureOf(call)).toEqual({
        title: ruErrors.upload.notion_rate_limit.title,
        detail: ruErrors.upload.notion_rate_limit.detail,
      });
    }
  );

  it.each(NOTION_CALLS)(
    'shows Russian copy, not the server text, for an unmapped Notion refusal during %s',
    async (_screen, call) => {
      stubNotionFailure(400, {
        message:
          'Notion turned that request down. Check that the page is shared with the 2anki integration in Notion, then try again. If it keeps happening, email support@2anki.net.',
      });

      expect(await failureOf(call)).toEqual({
        title: ruErrors.messages.notionRequestFailed.title,
        detail: ruErrors.messages.notionRequestFailed.detail,
      });
    }
  );

  it.each(NOTION_CALLS)(
    'shows Russian copy with no request path for a server error during %s',
    async (_screen, call) => {
      stubNotionFailure(500, { message: 'Unknown error.' });

      const shown = await failureOf(call);

      expect(shown).toEqual({
        title: ruErrors.messages.notionRequestFailed.title,
        detail: ruErrors.messages.notionRequestFailed.detail,
      });
      expect(JSON.stringify(shown)).not.toMatch(/\/api\/|HTTP error|Unknown/);
    }
  );
});
