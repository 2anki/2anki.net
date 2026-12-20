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

describe('LoginForm sign-in link button before an email is typed', () => {
  it('stays disabled but carries the legible disabled style', () => {
    render(
      <CookiesProvider>
        <MemoryRouter initialEntries={['/login']}>
          <LoginForm />
        </MemoryRouter>
      </CookiesProvider>
    );

    const button = screen.getByRole('button', {
      name: 'Email me a sign-in link',
    });

    expect(button).toBeDisabled();
    expect(button.className).toMatch(/submitButtonLegible/);
  });
});
