import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import NotionPagePicker from './NotionPagePicker';
import { NotionImportDrawer } from '../../ImageOcclusionPage/components/NotionImportDrawer';
import { Backend } from '../../../lib/backend/Backend';

const EXPIRED_SESSION = { message: 'Authentication required' };
const NOTION_TOKEN_REVOKED = {
  code: 'notion_unauthorized',
  message: 'Your Notion connection expired. Reconnect Notion.',
};

function stubPageList(body: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/favorite') {
        return new Response('[]', { status: 200 });
      }
      return new Response(JSON.stringify(body), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    })
  );
}

function pageListRequested() {
  return waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('notion/top-level-pages'),
      expect.anything()
    )
  );
}

const PICKERS = [
  [
    'the image occlusion Notion drawer',
    '/image-occlusion',
    /couldn't reach notion/i,
    () =>
      render(
        <NotionImportDrawer
          isOpen
          onClose={vi.fn()}
          onImport={vi.fn()}
          isPaying={false}
          currentCount={0}
        />
      ),
  ],
  [
    'the Ankify page picker',
    '/ankify',
    /couldn't load your notion pages/i,
    () =>
      render(
        <MemoryRouter>
          <NotionPagePicker
            backend={new Backend()}
            onSelect={vi.fn()}
            busyId={null}
            selectLabel="Make this a deck"
            busyLabel="Subscribing…"
            subscribedLabel="Subscribed"
          />
        </MemoryRouter>
      ),
  ],
] as const;

describe('Notion page pickers when the page list answers 401', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(PICKERS)(
    'sends an expired 2anki session in %s to login',
    async (_picker, pathname, _shownCopy, renderPicker) => {
      vi.stubGlobal('location', { pathname, href: '' });
      stubPageList(EXPIRED_SESSION);

      renderPicker();
      await pageListRequested();

      await waitFor(() => expect(globalThis.location.href).toBe('/login'));
    }
  );

  it.each(PICKERS)(
    'keeps %s on the page when only the Notion connection expired',
    async (_picker, pathname, shownCopy, renderPicker) => {
      vi.stubGlobal('location', { pathname, href: '' });
      stubPageList(NOTION_TOKEN_REVOKED);

      renderPicker();
      await pageListRequested();

      expect(await screen.findByText(shownCopy)).toBeInTheDocument();
      expect(globalThis.location.href).toBe('');
    }
  );
});
