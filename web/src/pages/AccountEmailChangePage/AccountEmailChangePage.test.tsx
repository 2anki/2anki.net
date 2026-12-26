import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import AccountEmailChangePage from './AccountEmailChangePage';

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
}));

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

import { post } from '../../lib/backend/api';
const mockPost = post as ReturnType<typeof vi.fn>;

function renderAt(address: string) {
  globalThis.history.pushState(null, '', address);
  const tree = (
    <BrowserRouter>
      <Routes>
        <Route
          path="/account/email-change"
          element={<AccountEmailChangePage />}
        />
      </Routes>
    </BrowserRouter>
  );
  return { tree, ...render(tree) };
}

describe('AccountEmailChangePage', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  afterEach(() => {
    globalThis.history.replaceState(null, '', '/');
  });

  it('takes the confirm token out of the address and still confirms it', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    renderAt('/account/email-change?token=change-secret&lang=de');
    await waitFor(() => {
      expect(screen.getByText('Email updated.')).toBeInTheDocument();
    });
    expect(globalThis.location.pathname).toBe('/account/email-change');
    expect(globalThis.location.search).toBe('?lang=de');
    expect(mockPost).toHaveBeenCalledWith('/api/users/email-change/confirm', {
      token: 'change-secret',
    });
  });

  it('keeps the confirmed state on a re-render after the token is gone', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    const { tree, rerender } = renderAt(
      '/account/email-change?token=change-secret'
    );
    await waitFor(() => {
      expect(screen.getByText('Email updated.')).toBeInTheDocument();
    });
    rerender(tree);
    expect(screen.getByText('Email updated.')).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('shows the invalid link state without a token', async () => {
    renderAt('/account/email-change');
    await waitFor(() => {
      expect(screen.getByText('Link expired or invalid.')).toBeInTheDocument();
    });
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('tells the page not to send its address as a referrer', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    renderAt('/account/email-change?token=change-secret');
    await waitFor(() => {
      expect(
        document.head
          .querySelector('meta[name="referrer"]')
          ?.getAttribute('content')
      ).toBe('no-referrer');
    });
  });
});
