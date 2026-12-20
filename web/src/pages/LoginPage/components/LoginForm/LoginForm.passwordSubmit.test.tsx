import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CookiesProvider } from 'react-cookie';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import LoginForm from '.';

const typedSecret = 'x'.repeat(12);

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

function submitWithPassword() {
  fireEvent.change(document.getElementById('password') as HTMLInputElement, {
    target: { value: typedSecret },
  });
  fireEvent.click(screen.getByRole('button', { name: /log in/i }));
}

describe('LoginForm password step submit', () => {
  let fetchSpy: MockInstance<typeof fetch>;

  beforeEach(() => {
    localStorage.clear();
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 401 }));
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('asks for a full address instead of calling the server', async () => {
    openPasswordStep('someone@example');
    submitWithPassword();

    expect(
      await screen.findByText(/enter a full email address/i)
    ).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends a non-ASCII address to the login request', async () => {
    openPasswordStep('bjørn@example.com');
    submitWithPassword();

    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const [, init] = fetchSpy.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toMatchObject({
      email: 'bjørn@example.com',
    });
  });

  it('keeps phone keyboards from capitalising or correcting the address', () => {
    const input = openPasswordStep('someone@example.com');

    expect(input).toHaveAttribute('inputmode', 'email');
    expect(input).toHaveAttribute('autocapitalize', 'none');
    expect(input).toHaveAttribute('spellcheck', 'false');
  });
});
