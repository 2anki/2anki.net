import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TrackerParentPicker from './TrackerParentPicker';
import ImportPagePicker from '../../ImportPage/components/NotionPagePicker';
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

async function pageListAnswered() {
  await waitFor(() =>
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('notion/top-level-pages'),
      expect.anything()
    )
  );
}

function renderTrackerPicker() {
  return render(
    <TrackerParentPicker
      backend={new Backend()}
      busy={false}
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
    />
  );
}

const PICKERS = [
  ['the Ankify tracker picker', '/ankify', renderTrackerPicker],
  [
    'the import page picker',
    '/import',
    () =>
      render(
        <ImportPagePicker
          selectedPageId={null}
          onPageSelected={vi.fn()}
          disabled={false}
        />
      ),
  ],
] as const;

describe('page list pickers when the page list answers 401', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(PICKERS)(
    'sends an expired 2anki session in %s to login',
    async (_picker, pathname, renderPicker) => {
      vi.stubGlobal('location', { pathname, href: '' });
      stubPageList(EXPIRED_SESSION);

      renderPicker();
      await pageListAnswered();

      await waitFor(() => expect(globalThis.location.href).toBe('/login'));
    }
  );

  it('keeps the Ankify tracker picker on the page when only the Notion connection expired', async () => {
    vi.stubGlobal('location', { pathname: '/ankify', href: '' });
    stubPageList(NOTION_TOKEN_REVOKED);

    renderTrackerPicker();
    await pageListAnswered();

    expect(
      await screen.findByText(/couldn't load your notion pages/i)
    ).toBeInTheDocument();
    expect(globalThis.location.href).toBe('');
  });
});
