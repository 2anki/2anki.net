import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { BrowserRouter, MemoryRouter, Route, Routes } from 'react-router-dom';
import AccountClaimPage from './AccountClaimPage';

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
}));

import { post } from '../../lib/backend/api';
const mockPost = post as ReturnType<typeof vi.fn>;

vi.mock('../../components/Skeleton/Skeleton', () => ({
  SkeletonPage: () => <div data-testid="skeleton" />,
}));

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

  it('shows invalid/expired state when no token in URL', async () => {
    renderWithToken();
    await waitFor(() => {
      expect(screen.getByText('Invalid or expired link.')).toBeTruthy();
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
    const tree = (
      <BrowserRouter>
        <Routes>
          <Route path="/account/claim" element={<AccountClaimPage />} />
        </Routes>
      </BrowserRouter>
    );
    return { tree, ...render(tree) };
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

  it('keeps the confirmed state on a re-render after the token is gone', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    const { tree, rerender } = renderAt('/account/claim?token=claim-secret');
    await waitFor(() => {
      expect(screen.getByText('Subscription claimed.')).toBeInTheDocument();
    });
    rerender(tree);
    expect(screen.getByText('Subscription claimed.')).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledTimes(1);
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
