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

  it.each([
    ['a legacy username', 'legacy-username'],
    ['a stored address without a dot after the @', 'someone@example'],
    ['a 255-character stored address', `${'x'.repeat(243)}@example.com`],
  ])('sends %s to the login request', async (_label, identifier) => {
    openPasswordStep(identifier);
    submitWithPassword();

    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toContain('/api/users/login');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      email: identifier,
    });
  });

  it('shows the wrong-credentials answer when a legacy username is refused', async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ message: 'Wrong email or password.' }), {
        status: 401,
      })
    );
    openPasswordStep('legacy-username');
    submitWithPassword();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /wrong email or password/i
    );
    expect(
      screen.queryByText(/enter a full email address/i)
    ).not.toBeInTheDocument();
  });

  it('does not send an empty identifier to the login request', () => {
    openPasswordStep('');
    fireEvent.change(document.getElementById('password') as HTMLInputElement, {
      target: { value: typedSecret },
    });
    const logIn = screen.getByRole('button', { name: /log in/i });

    expect(logIn).toBeDisabled();
    fireEvent.submit(logIn.closest('form') as HTMLFormElement);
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
