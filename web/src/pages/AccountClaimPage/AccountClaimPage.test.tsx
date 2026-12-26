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
import AccountClaimPage from './AccountClaimPage';

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
}));

import { post } from '../../lib/backend/api';
const mockPost = post as ReturnType<typeof vi.fn>;

vi.mock('../../components/Skeleton/Skeleton', () => ({
  SkeletonPage: () => <div data-testid="skeleton" />,
}));

function NavigateAwayFromToken({ to }: Readonly<{ to: string }>) {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(to, { replace: true })}>
      leave token address
    </button>
  );
}

function renderWithNavigation(path: string, strippedPath: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/account/claim"
          element={
            <>
              <AccountClaimPage />
              <NavigateAwayFromToken to={strippedPath} />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

function renderWithToken(token?: string, extraQuery = '') {
  const path = token
    ? `/account/claim?token=${token}${extraQuery}`
    : '/account/claim';
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/account/claim" element={<AccountClaimPage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('AccountClaimPage', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it('asks to reopen the emailed link when no token in URL', async () => {
    renderWithToken();
    await waitFor(() => {
      expect(
        screen.getByText('Open the link from your email again.')
      ).toBeInTheDocument();
    });
  });

  it('shows success state on successful confirm', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    renderWithToken('valid-token-abc');
    await waitFor(() => {
      expect(screen.getByText('Subscription claimed.')).toBeTruthy();
    });
  });

  it('shows already-claimed state when token was already used', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      status: 409,
      json: vi
        .fn()
        .mockResolvedValue({ message: 'This link is already used.' }),
    });
    renderWithToken('used-token');
    await waitFor(() => {
      expect(screen.getByText('Link already used.')).toBeTruthy();
    });
  });

  it('shows active subscription state when user already subscribed', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      status: 409,
      json: vi.fn().mockResolvedValue({
        message: 'This account already has an active subscription.',
      }),
    });
    renderWithToken('some-token');
    await waitFor(() => {
      expect(
        screen.getByText('Account already has a subscription.')
      ).toBeTruthy();
    });
    expect(
      screen.getByText(/sign out and confirm your email with a sign-in link/)
    ).toBeTruthy();
  });

  it('shows invalid/expired state for an expired or invalid token', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({
        message: 'Invalid or expired confirmation link.',
      }),
    });
    renderWithToken('expired-token');
    await waitFor(() => {
      expect(screen.getByText('Invalid or expired link.')).toBeTruthy();
    });
  });

  it('confirms a pass claim against the pass endpoint and shows kind and expiry', async () => {
    mockPost.mockResolvedValue({
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        kind: 'pass',
        passKind: 'Week Pass',
        expiresAt: '2026-08-03T10:00:00.000Z',
      }),
    });
    renderWithToken('pass-token', '&kind=pass');
    await waitFor(() => {
      expect(screen.getByText('Pass claimed.')).toBeTruthy();
    });
    expect(mockPost).toHaveBeenCalledWith('/api/passes/claim/confirm', {
      token: 'pass-token',
    });
    expect(screen.getByText(/Week Pass/)).toBeTruthy();
    expect(screen.getByText(/3 August 2026/)).toBeTruthy();
  });

  it('shows the pass-already-claimed state', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      status: 409,
      json: vi.fn().mockResolvedValue({ reason: 'already_claimed' }),
    });
    renderWithToken('pass-token', '&kind=pass');
    await waitFor(() => {
      expect(screen.getByText('Pass already claimed.')).toBeTruthy();
    });
  });

  it('keeps the confirmed state after the router moves to the stripped address', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    renderWithNavigation('/account/claim?token=claim-secret', '/account/claim');
    await waitFor(() => {
      expect(screen.getByText('Subscription claimed.')).toBeInTheDocument();
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'leave token address' })
    );
    await waitFor(() => {
      expect(screen.getByText('Subscription claimed.')).toBeInTheDocument();
    });
    expect(screen.queryByText('Invalid or expired link.')).toBeNull();
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a network error', () => Promise.reject(new TypeError('offline'))],
    ['a server error', () => Promise.resolve({ ok: false, status: 503 })],
  ])(
    'offers a retry that resends the held token after %s',
    async (_label, failOnce) => {
      mockPost
        .mockImplementationOnce(failOnce)
        .mockResolvedValueOnce({ ok: true, status: 200 });
      renderWithNavigation(
        '/account/claim?token=claim-secret',
        '/account/claim'
      );
      const retry = await screen.findByRole('button', { name: 'Try again' });
      expect(screen.queryByText('Invalid or expired link.')).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: 'leave token address' })
      );
      fireEvent.click(retry);
      await waitFor(() => {
        expect(screen.getByText('Subscription claimed.')).toBeInTheDocument();
      });
      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(mockPost).toHaveBeenLastCalledWith(
        '/api/subscriptions/claim/confirm',
        { token: 'claim-secret' }
      );
    }
  );

  it('offers a retry on a pass claim after a network error', async () => {
    mockPost
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({
          passKind: 'Week Pass',
          expiresAt: '2026-08-03T10:00:00.000Z',
        }),
      });
    renderWithNavigation(
      '/account/claim?token=pass-token&kind=pass',
      '/account/claim?kind=pass'
    );
    const retry = await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(
      screen.getByRole('button', { name: 'leave token address' })
    );
    fireEvent.click(retry);
    await waitFor(() => {
      expect(screen.getByText('Pass claimed.')).toBeInTheDocument();
    });
    expect(mockPost).toHaveBeenLastCalledWith('/api/passes/claim/confirm', {
      token: 'pass-token',
    });
  });

  it('keeps the expired state without a retry for a 4xx rejection', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      status: 400,
      json: vi.fn().mockResolvedValue({
        message: 'Invalid or expired confirmation link.',
      }),
    });
    renderWithToken('expired-token');
    await waitFor(() => {
      expect(screen.getByText('Invalid or expired link.')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('shows the pass-expired state', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      status: 410,
      json: vi.fn().mockResolvedValue({ reason: 'pass_expired' }),
    });
    renderWithToken('pass-token', '&kind=pass');
    await waitFor(() => {
      expect(screen.getByText('This pass has expired.')).toBeTruthy();
    });
  });
});

describe('AccountClaimPage address bar', () => {
  function renderAt(address: string) {
    globalThis.history.pushState(null, '', address);
    return render(
      <BrowserRouter>
        <Routes>
          <Route path="/account/claim" element={<AccountClaimPage />} />
        </Routes>
      </BrowserRouter>
    );
  }

  beforeEach(() => {
    mockPost.mockReset();
  });

  afterEach(() => {
    globalThis.history.replaceState(null, '', '/');
  });

  it('takes the claim token out of the address and still confirms it', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    renderAt('/account/claim?token=claim-secret');
    await waitFor(() => {
      expect(screen.getByText('Subscription claimed.')).toBeInTheDocument();
    });
    expect(globalThis.location.pathname).toBe('/account/claim');
    expect(globalThis.location.search).toBe('');
    expect(mockPost).toHaveBeenCalledWith('/api/subscriptions/claim/confirm', {
      token: 'claim-secret',
    });
  });

  it('keeps the pass kind param while dropping the token', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      status: 409,
      json: vi.fn().mockResolvedValue({ reason: 'already_claimed' }),
    });
    renderAt('/account/claim?token=pass-secret&kind=pass');
    await waitFor(() => {
      expect(screen.getByText('Pass already claimed.')).toBeInTheDocument();
    });
    expect(globalThis.location.search).toBe('?kind=pass');
    expect(mockPost).toHaveBeenCalledWith('/api/passes/claim/confirm', {
      token: 'pass-secret',
    });
  });

  it('tells the page not to send its address as a referrer', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    renderAt('/account/claim?token=claim-secret');
    await waitFor(() => {
      expect(
        document.head
          .querySelector('meta[name="referrer"]')
          ?.getAttribute('content')
      ).toBe('no-referrer');
    });
  });
});
