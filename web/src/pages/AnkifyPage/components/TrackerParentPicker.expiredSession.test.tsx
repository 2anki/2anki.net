import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TrackerParentPicker from './TrackerParentPicker';
import { Backend } from '../../../lib/backend/Backend';

const EXPIRED_SESSION = { message: 'Authentication required' };
const NOTION_TOKEN_REVOKED = {
  code: 'notion_unauthorized',
  message: 'Your Notion connection expired. Reconnect Notion.',
};

function stubPageList(body: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
    )
  );
}

function renderPicker() {
  return render(
    <TrackerParentPicker
      backend={new Backend()}
      busy={false}
      onConfirm={vi.fn()}
      onCancel={vi.fn()}
    />
  );
}

describe('the Ankify tracker picker when the page list answers 401', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('location', { pathname: '/ankify', href: '' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends an expired 2anki session to login', async () => {
    stubPageList(EXPIRED_SESSION);

    renderPicker();

    await waitFor(() => expect(globalThis.location.href).toBe('/login'));
  });

  it('stays on the page when only the Notion connection expired', async () => {
    stubPageList(NOTION_TOKEN_REVOKED);

    renderPicker();

    expect(
      await screen.findByText(/couldn't load your notion pages/i)
    ).toBeInTheDocument();
    expect(globalThis.location.href).toBe('');
  });
});
