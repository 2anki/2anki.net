import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AccountEmailChangePage from './AccountEmailChangePage';

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
}));

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

import { post } from '../../lib/backend/api';
const mockPost = post as ReturnType<typeof vi.fn>;

describe('AccountEmailChangePage without a token', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it('says the link left the page and sends no confirm', async () => {
    render(
      <MemoryRouter initialEntries={['/account/email-change']}>
        <Routes>
          <Route
            path="/account/email-change"
            element={<AccountEmailChangePage />}
          />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(
        screen.getByText('Your link is no longer on this page.')
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        "If you already confirmed, you're done. If not, open the link from your email again to confirm the new email."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Link expired or invalid.')).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
  });
});
