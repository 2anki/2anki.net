import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/account/email-change"
          element={<AccountEmailChangePage />}
        />
      </Routes>
    </MemoryRouter>
  );
}

async function accountLinkHref() {
  const link = await screen.findByRole('link', { name: 'Go to account' });
  return link.getAttribute('href');
}

describe('AccountEmailChangePage account link', () => {
  beforeEach(() => {
    mockPost.mockReset();
  });

  it('keeps the email-changed banner flag after a successful confirm', async () => {
    mockPost.mockResolvedValue({ ok: true, status: 200 });
    renderAt('/account/email-change?token=valid');
    expect(await accountLinkHref()).toBe('/account?email_changed=1');
  });

  it('links to the plain account page when the token is missing', async () => {
    renderAt('/account/email-change');
    expect(await accountLinkHref()).toBe('/account');
  });

  it.each([
    ['invalid', {}],
    ['taken', { reason: 'email_taken' }],
  ])(
    'links to the plain account page when the link is %s',
    async (_label, body) => {
      mockPost.mockResolvedValue({
        ok: false,
        status: 400,
        json: vi.fn().mockResolvedValue(body),
      });
      renderAt('/account/email-change?token=used');
      expect(await accountLinkHref()).toBe('/account');
    }
  );
});
