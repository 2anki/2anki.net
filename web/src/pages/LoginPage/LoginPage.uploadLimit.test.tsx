import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { CookiesProvider } from 'react-cookie';
import { LoginPage } from './LoginPage';

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
  }),
}));

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    login: vi.fn(),
    requestMagicLink: vi.fn(),
  }),
}));

describe('LoginPage after hitting the upload limit', () => {
  it('shows only the sign-in form without the example card', () => {
    const { container } = render(
      <CookiesProvider>
        <MemoryRouter initialEntries={['/login?error=upload_limit_exceeded']}>
          <LoginPage />
        </MemoryRouter>
      </CookiesProvider>
    );
    expect(
      screen.getByRole('heading', { name: 'Log in to 2anki' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('figure')).toBeNull();
    expect(container.querySelector('[class*="aside"]')).toBeNull();
  });
});
