import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import AccountClaimPage from './AccountClaimPage';

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
}));

import { post } from '../../lib/backend/api';
const mockPost = post as ReturnType<typeof vi.fn>;

vi.mock('../../components/Skeleton/Skeleton', () => ({
  SkeletonPage: () => <div data-testid="skeleton" />,
}));

function LoginProbe() {
  const location = useLocation();
  return (
    <output data-testid="login-address">{`${location.pathname}${location.search}`}</output>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/account/claim" element={<AccountClaimPage />} />
        <Route path="/login" element={<LoginProbe />} />
      </Routes>
    </MemoryRouter>
  );
}

const unauthorized = { ok: false, status: 401, json: vi.fn() };

const claims = [
  {
    label: 'a subscription claim',
    path: '/account/claim?token=sub-token',
    endpoint: '/api/subscriptions/claim/confirm',
    token: 'sub-token',
    confirmed: {
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({}),
    },
    successText: 'Subscription claimed.',
  },
  {
    label: 'a pass claim',
    path: '/account/claim?token=pass-token&kind=pass',
    endpoint: '/api/passes/claim/confirm',
    token: 'pass-token',
    confirmed: {
      ok: true,
      status: 200,
      json: vi.fn().mockResolvedValue({
        passKind: 'Week Pass',
        expiresAt: '2027-01-02T00:00:00.000Z',
      }),
    },
    successText: 'Pass claimed.',
  },
];

async function bounceToSignIn(path: string) {
  mockPost.mockResolvedValue(unauthorized);
  const view = renderAt(path);
  const address = await screen.findByTestId('login-address');
  const bounced = address.textContent ?? '';
  view.unmount();
  return bounced;
}

describe('AccountClaimPage when the session expired before the confirm', () => {
  beforeEach(() => {
    mockPost.mockReset();
    globalThis.sessionStorage.clear();
  });

  it.each(claims)(
    'sends $label to sign in with no token in the address after a 401',
    async ({ path, endpoint, token }) => {
      const bounced = await bounceToSignIn(path);

      expect(bounced).toBe('/login?redirect=%2Faccount%2Fclaim');
      expect(bounced).not.toContain(token);
      expect(mockPost).toHaveBeenCalledWith(endpoint, { token });
    }
  );

  it.each(claims)(
    'finishes $label at the bare claim address after signing in',
    async ({ path, endpoint, token, confirmed, successText }) => {
      await bounceToSignIn(path);
      mockPost.mockReset();
      mockPost.mockResolvedValue(confirmed);

      renderAt('/account/claim');

      expect(
        await screen.findByRole('heading', { name: successText })
      ).toBeInTheDocument();
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPost).toHaveBeenCalledWith(endpoint, { token });
    }
  );

  it('uses the held claim once, so a later visit asks for the emailed link', async () => {
    await bounceToSignIn('/account/claim?token=sub-token');
    mockPost.mockReset();
    mockPost.mockResolvedValue(claims[0].confirmed);
    const first = renderAt('/account/claim');
    await screen.findByRole('heading', { name: 'Subscription claimed.' });
    first.unmount();
    mockPost.mockReset();

    renderAt('/account/claim');

    expect(
      await screen.findByText('Your link is no longer on this page.')
    ).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('confirms the token in the address over an older held claim', async () => {
    await bounceToSignIn('/account/claim?token=old-token');
    mockPost.mockReset();
    mockPost.mockResolvedValue(claims[0].confirmed);

    renderAt('/account/claim?token=new-token');

    await screen.findByRole('heading', { name: 'Subscription claimed.' });
    expect(mockPost).toHaveBeenCalledWith('/api/subscriptions/claim/confirm', {
      token: 'new-token',
    });
    await waitFor(() => {
      expect(globalThis.sessionStorage.length).toBe(0);
    });
  });
});
