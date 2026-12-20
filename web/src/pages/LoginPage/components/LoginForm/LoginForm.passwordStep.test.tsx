import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CookiesProvider } from 'react-cookie';
import { describe, expect, it } from 'vitest';
import LoginForm from '.';

function openPasswordStep(email: string) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CookiesProvider>
        <MemoryRouter initialEntries={['/login']}>
          <LoginForm />
        </MemoryRouter>
      </CookiesProvider>
    </QueryClientProvider>
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: email } });
  fireEvent.click(screen.getByText(/use password/i));
  return screen.getByRole('textbox') as HTMLInputElement;
}

describe('LoginForm password step', () => {
  it('lets a half-typed email be finished', () => {
    const input = openPasswordStep('some');

    expect(input).not.toHaveAttribute('readonly');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'someone@example.com' } });
    expect(input).toHaveValue('someone@example.com');
  });

  it('focuses the password field when the email is already complete', () => {
    openPasswordStep('someone@example.com');

    expect(document.activeElement).toHaveAttribute('id', 'password');
  });
});
