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

function sentBodies(fetchSpy: MockInstance<typeof fetch>) {
  return fetchSpy.mock.calls.map(([, init]) =>
    JSON.parse(String(init?.body ?? '{}'))
  );
}

describe('LoginForm password step', () => {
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

  it('does not let the browser refuse a non-ASCII address', () => {
    const input = openPasswordStep('bjørn@example.com');

    expect(input.checkValidity()).toBe(true);
    expect(input).toHaveAttribute('inputmode', 'email');
  });

  it('drops stray spaces around a corrected address', () => {
    const input = openPasswordStep('some');

    fireEvent.change(input, { target: { value: ' someone@example.com ' } });

    expect(input).toHaveValue('someone@example.com');
  });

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

  it('keeps the email name and autocomplete so password managers can fill it', () => {
    const input = openPasswordStep('some');

    expect(input).toHaveAttribute('name', 'email');
    expect(input).toHaveAttribute('autocomplete', 'email');
  });

  it('remembers an email corrected on the password step', () => {
    const input = openPasswordStep('some@exa');
    fireEvent.change(input, { target: { value: 'someone@example.com' } });
    fireEvent.blur(input);

    expect(localStorage.getItem('email')).toBe('someone@example.com');
  });

  it('carries the corrected email back to the sign-in link step on Change', () => {
    const input = openPasswordStep('some');
    fireEvent.change(input, { target: { value: 'someone@example.com' } });
    fireEvent.click(screen.getByText(/^change$/i));

    expect(screen.getByRole('textbox')).toHaveValue('someone@example.com');
    expect(document.getElementById('password')).toBeNull();
  });

  it('clears the previous error while a new sign-in is in flight', async () => {
    openPasswordStep('someone@example.com');
    fireEvent.change(document.getElementById('password') as HTMLInputElement, {
      target: { value: typedSecret },
    });
    fireEvent.click(screen.getByRole('button', { name: /log in/i }));
    await screen.findByRole('alert');

    fetchSpy.mockReturnValue(new Promise<Response>(() => {}));
    fireEvent.click(screen.getByRole('button', { name: /log in/i }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('logs in with the corrected email', async () => {
    const input = openPasswordStep('some');
    fireEvent.change(input, { target: { value: 'someone@example.com' } });
    fireEvent.change(document.getElementById('password') as HTMLInputElement, {
      target: { value: typedSecret },
    });
    fireEvent.click(screen.getByRole('button', { name: /log in/i }));

    await waitFor(() =>
      expect(sentBodies(fetchSpy)).toContainEqual(
        expect.objectContaining({ email: 'someone@example.com' })
      )
    );
  });

  it('logs in with the corrected email from the MCP connector redirect', async () => {
    globalThis.history.pushState(
      {},
      '',
      '/login?redirect=%2Fmcp%2Fauthorize%3Fclient_id%3Dabc'
    );
    try {
      const input = openPasswordStep('some');
      fireEvent.change(input, { target: { value: 'someone@example.com' } });
      fireEvent.change(
        document.getElementById('password') as HTMLInputElement,
        { target: { value: typedSecret } }
      );
      fireEvent.click(screen.getByRole('button', { name: /log in/i }));

      await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
      const [url, init] = fetchSpy.mock.calls[0];
      expect(String(url)).toContain(
        '?redirect=%2Fmcp%2Fauthorize%3Fclient_id%3Dabc'
      );
      expect(JSON.parse(String(init?.body))).toMatchObject({
        email: 'someone@example.com',
      });
    } finally {
      globalThis.history.pushState({}, '', '/');
    }
  });

  it('sends the sign-in link to the corrected email', async () => {
    const input = openPasswordStep('some');
    fireEvent.change(input, { target: { value: 'someone@example.com' } });
    fireEvent.click(screen.getByText(/send a login link instead/i));

    await waitFor(() =>
      expect(sentBodies(fetchSpy)).toContainEqual(
        expect.objectContaining({ email: 'someone@example.com' })
      )
    );
  });
});
