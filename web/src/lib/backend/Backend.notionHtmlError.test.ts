import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import ruErrors from '../i18n/locales/ru/errors.json';
import { classifyError } from '../../components/errors/helpers/getErrorMessage';
import { Backend } from './Backend';

const GATEWAY_PAGE =
  '<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1></center></body></html>';

const SEARCH_CALLS = [
  ['search', (backend: Backend) => backend.search('biology')],
  ['the page list', (backend: Backend) => backend.searchTopLevelPages('')],
] as const;

function stubNotionResponse(status: number, body: string, contentType: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/favorite') {
        return new Response('[]', { status: 200 });
      }
      return new Response(body, {
        status,
        headers: { 'Content-Type': contentType },
      });
    })
  );
}

async function failureOf(call: (backend: Backend) => Promise<unknown>) {
  try {
    await call(new Backend());
  } catch (error) {
    return error;
  }
  throw new Error('expected the Notion call to fail');
}

describe('Notion search when the gateway answers with an HTML page', () => {
  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('location', { pathname: '/notion', href: '' });
    await i18n.changeLanguage('ru');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  it.each(SEARCH_CALLS)(
    'shows the localized Notion request copy, not a JSON parse error, for a 502 during %s',
    async (_screen, call) => {
      stubNotionResponse(502, GATEWAY_PAGE, 'text/html');

      const shown = classifyError(await failureOf(call));

      expect(shown).toEqual({
        title: ruErrors.messages.notionRequestFailed.title,
        detail: ruErrors.messages.notionRequestFailed.detail,
      });
      expect(JSON.stringify(shown)).not.toMatch(/JSON|Unexpected token|<body/);
    }
  );

  it.each(SEARCH_CALLS)(
    'sends an expired session to login for a 401 with an HTML body during %s',
    async (_screen, call) => {
      stubNotionResponse(401, GATEWAY_PAGE, 'text/html');

      const error = await failureOf(call);

      expect(error).toMatchObject({ status: 401 });
      expect(globalThis.location.href).toBe('/login');
    }
  );

  it.each(SEARCH_CALLS)(
    'returns the pages from a 200 JSON body during %s',
    async (_screen, call) => {
      stubNotionResponse(
        200,
        JSON.stringify({
          results: [
            {
              id: 'p1',
              object: 'page',
              title: 'Biology',
              url: 'https://www.notion.so/p1',
              properties: {
                title: { type: 'title', title: [{ plain_text: 'Biology' }] },
              },
              parent: { type: 'workspace' },
            },
          ],
        }),
        'application/json'
      );

      const pages = await call(new Backend());

      expect(pages).toEqual([
        expect.objectContaining({ id: 'p1', title: 'Biology', object: 'page' }),
      ]);
    }
  );
});
