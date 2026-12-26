import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import AccountClaimPage from './AccountClaimPage';
import { HELD_CLAIM_MAX_AGE_MS } from './heldClaim';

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

const bouncedAt = Date.UTC(2026, 11, 26, 12, 0, 0);

describe('AccountClaimPage when sign-in after the bounce takes too long', () => {
  beforeEach(() => {
    mockPost.mockReset();
    globalThis.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks for the emailed link when sign-in took longer than ten minutes', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(bouncedAt);
    mockPost.mockResolvedValue({ ok: false, status: 401, json: vi.fn() });
    const bounce = renderAt('/account/claim?token=sub-token');
    await screen.findByTestId('login-address');
    bounce.unmount();
    mockPost.mockReset();

    now.mockReturnValue(bouncedAt + HELD_CLAIM_MAX_AGE_MS + 1);
    renderAt('/account/claim');

    expect(
      await screen.findByText('Your link is no longer on this page.')
    ).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
    expect(globalThis.sessionStorage.length).toBe(0);
  });
});
