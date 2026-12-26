import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import {
  BrowserRouter,
  MemoryRouter,
  Route,
  Routes,
  useNavigate,
} from 'react-router-dom';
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
  return render(
    <BrowserRouter>
      <Routes>
        <Route
          path="/account/email-change"
          element={<AccountEmailChangePage />}
        />
      </Routes>
    </BrowserRouter>
  );
}

function NavigateAwayFromToken() {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate('/account/email-change', { replace: true })}
    >
      leave token address
    </button>
  );
}

function renderWithNavigation(address: string) {
  return render(
    <MemoryRouter initialEntries={[address]}>
      <Routes>
        <Route
          path="/account/email-change"
          element={
            <>
              <AccountEmailChangePage />
              <NavigateAwayFromToken />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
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

  it('keeps the confirmed state after the router moves to the stripped address', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    renderWithNavigation('/account/email-change?token=change-secret');
    await waitFor(() => {
      expect(screen.getByText('Email updated.')).toBeInTheDocument();
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'leave token address' })
    );
    await waitFor(() => {
      expect(screen.getByText('Email updated.')).toBeInTheDocument();
    });
    expect(screen.queryByText('Link expired or invalid.')).toBeNull();
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('offline'))],
    ['a server error', () => Promise.resolve({ ok: false, status: 502 })],
  ])(
    'offers a retry that resends the held token after %s',
    async (_label, failOnce) => {
      mockPost
        .mockImplementationOnce(failOnce)
        .mockResolvedValueOnce({ ok: true, status: 200 });
      renderWithNavigation('/account/email-change?token=change-secret');
      const retry = await screen.findByRole('button', { name: 'Try again' });
      expect(screen.queryByText('Link expired or invalid.')).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: 'leave token address' })
      );
      fireEvent.click(retry);
      await waitFor(() => {
        expect(screen.getByText('Email updated.')).toBeInTheDocument();
      });
      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(mockPost).toHaveBeenLastCalledWith(
        '/api/users/email-change/confirm',
        { token: 'change-secret' }
      );
    }
  );

  it('keeps the invalid state without a retry for a 4xx rejection', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({ reason: 'invalid_token' }),
    });
    renderAt('/account/email-change?token=change-secret');
    await waitFor(() => {
      expect(screen.getByText('Link expired or invalid.')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('asks to reopen the emailed link without a token', async () => {
    renderAt('/account/email-change');
    await waitFor(() => {
      expect(
        screen.getByText('Open the link from your email again.')
      ).toBeInTheDocument();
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
