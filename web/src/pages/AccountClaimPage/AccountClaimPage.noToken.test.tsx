import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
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

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/account/claim" element={<AccountClaimPage />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('AccountClaimPage without a token', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it.each(['/account/claim', '/account/claim?kind=pass'])(
    'asks to reopen the emailed link at %s and sends no confirm',
    async (path) => {
      renderAt(path);
      await waitFor(() => {
        expect(
          screen.getByText('Open the link from your email again.')
        ).toBeInTheDocument();
      });
      expect(
        screen.getByText(
          'This page no longer has your link, so nothing was confirmed. Open the link from your email again to finish the claim.'
        )
      ).toBeInTheDocument();
      expect(screen.queryByText('Invalid or expired link.')).toBeNull();
      expect(mockPost).not.toHaveBeenCalled();
    }
  );
});
