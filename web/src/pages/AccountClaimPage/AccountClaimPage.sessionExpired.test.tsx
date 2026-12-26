import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AccountClaimPage from './AccountClaimPage';

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
}));

import { post } from '../../lib/backend/api';
const mockPost = post as ReturnType<typeof vi.fn>;

vi.mock('../../components/Skeleton/Skeleton', () => ({
  SkeletonPage: () => <div data-testid="skeleton" />,
}));

describe('AccountClaimPage when the session expired before the confirm', () => {
  const originalLocation = globalThis.location;
  let assignedHref: string | undefined;

  beforeEach(() => {
    mockPost.mockReset();
    assignedHref = undefined;
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        get href() {
          return assignedHref ?? originalLocation.href;
        },
        set href(value: string) {
          assignedHref = value;
        },
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it.each([
    [
      'a subscription claim',
      '/account/claim?token=sub-token',
      '/api/subscriptions/claim/confirm',
      '/account/claim?token=sub-token',
    ],
    [
      'a pass claim',
      '/account/claim?token=pass-token&kind=pass',
      '/api/passes/claim/confirm',
      '/account/claim?token=pass-token&kind=pass',
    ],
  ])(
    'sends %s to login with the held token after a 401',
    async (_label, path, endpoint, expectedNext) => {
      mockPost.mockResolvedValue({ ok: false, status: 401, json: vi.fn() });
      render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/account/claim" element={<AccountClaimPage />} />
          </Routes>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(assignedHref).toBe(
          `/login?next=${encodeURIComponent(expectedNext)}`
        );
      });
      expect(mockPost).toHaveBeenCalledWith(endpoint, {
        token: path.includes('pass') ? 'pass-token' : 'sub-token',
      });
    }
  );
});
