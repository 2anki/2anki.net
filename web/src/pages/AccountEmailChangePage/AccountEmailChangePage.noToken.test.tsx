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

  it('asks to reopen the emailed link and sends no confirm', async () => {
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
        screen.getByText('Open the link from your email again.')
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText(
        'This page no longer has your link, so nothing was confirmed. Open the link from your email again to confirm the new email.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Link expired or invalid.')).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
  });
});
