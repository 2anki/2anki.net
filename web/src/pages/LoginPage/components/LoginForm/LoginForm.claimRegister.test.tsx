import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { CookiesProvider } from 'react-cookie';
import LoginForm from './index';

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    login: vi.fn(),
    requestMagicLink: vi.fn(),
  }),
}));

describe('LoginForm account claim sign-up link', () => {
  it('keeps the claim page on the sign-up link so a new account returns to it', () => {
    render(
      <CookiesProvider>
        <MemoryRouter initialEntries={['/login?redirect=%2Faccount%2Fclaim']}>
          <LoginForm />
        </MemoryRouter>
      </CookiesProvider>
    );

    expect(
      screen.getByText("Sign up — it's free").closest('a')
    ).toHaveAttribute('href', '/register?redirect=%2Faccount%2Fclaim');
  });
});
