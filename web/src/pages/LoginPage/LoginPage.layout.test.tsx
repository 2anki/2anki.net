import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { CookiesProvider } from 'react-cookie';
import { LoginPage } from './LoginPage';
import { mockDevice } from '../../test/mockDevice';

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

function renderLoginPage(entry: string) {
  return render(
    <CookiesProvider>
      <MemoryRouter initialEntries={[entry]}>
        <LoginPage />
      </MemoryRouter>
    </CookiesProvider>
  );
}

function expectFormWithoutExampleCard(container: HTMLElement) {
  expect(
    screen.getByRole('heading', { name: 'Log in to 2anki' })
  ).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Email' })).toBeInTheDocument();
  expect(screen.queryByRole('figure')).toBeNull();
  expect(container.querySelector('[class*="aside"]')).toBeNull();
}

describe('LoginPage layout', () => {
  let restoreDevice = () => {};

  afterEach(() => {
    restoreDevice();
    restoreDevice = () => {};
  });

  it.each([
    ['a returning user', '/login'],
    [
      'an MCP connector sign-in',
      '/login?redirect=%2Fmcp%2Fauthorize%3Fclient_id%3Dabc',
    ],
    ['a failed Google sign-in', '/login?error=google_signin_failed'],
    ['a failed Microsoft sign-in', '/login?error=microsoft_signin_failed'],
  ])('shows only the sign-in form for %s', (_, entry) => {
    const { container } = renderLoginPage(entry);
    expectFormWithoutExampleCard(container);
  });

  it('shows only the sign-in form and the notice inside an in-app browser', () => {
    restoreDevice = mockDevice('instagramIphone');
    const { container } = renderLoginPage('/login');
    expect(
      screen.getByText(
        /Google sign-in doesn't work in this app's built-in browser/
      )
    ).toBeInTheDocument();
    expectFormWithoutExampleCard(container);
  });
});
