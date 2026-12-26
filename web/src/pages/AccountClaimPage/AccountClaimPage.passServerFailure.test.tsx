import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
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

describe('AccountClaimPage pass claim server failure', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it('offers a retry on a pass claim after a 5xx without reading its body', async () => {
    const failedJson = vi.fn();
    mockPost
      .mockResolvedValueOnce({ ok: false, status: 503, json: failedJson })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({
          passKind: 'Week Pass',
          expiresAt: '2026-08-03T10:00:00.000Z',
        }),
      });
    render(
      <MemoryRouter
        initialEntries={['/account/claim?token=pass-token&kind=pass']}
      >
        <Routes>
          <Route
            path="/account/claim"
            element={
              <>
                <AccountClaimPage />
                <NavigateAwayFromToken to="/account/claim?kind=pass" />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );
    const retry = await screen.findByRole('button', { name: 'Try again' });
    fireEvent.click(
      screen.getByRole('button', { name: 'leave token address' })
    );
    fireEvent.click(retry);
    await waitFor(() => {
      expect(screen.getByText('Pass claimed.')).toBeInTheDocument();
    });
    expect(failedJson).not.toHaveBeenCalled();
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPost).toHaveBeenLastCalledWith('/api/passes/claim/confirm', {
      token: 'pass-token',
    });
  });
});
