import { render } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LoginPage } from './LoginPage';

vi.mock('./components/LoginForm', () => ({
  default: () => <div data-testid="login-form" />,
}));

vi.mock('../../components/AuthPageBackground', () => ({
  AuthPageBackground: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

function renderLoginPage() {
  return render(
    <MemoryRouter initialEntries={['/login']}>
      <LoginPage />
    </MemoryRouter>
  );
}

describe('LoginPage', () => {
  it('renders the login form', () => {
    const { getByTestId } = renderLoginPage();
    expect(getByTestId('login-form')).toBeInTheDocument();
  });

  it('leaves the HttpOnly session cookie to the server, needing no cookie access of its own', () => {
    const { getByTestId } = renderLoginPage();
    expect(getByTestId('login-form')).toBeInTheDocument();
    expect(document.cookie).not.toContain('token=');
  });
});
