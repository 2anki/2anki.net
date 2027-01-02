import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AccountPage from './AccountPage';

function openAccount(path = '/account') {
  let withdrawn = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('users/debug/locals')) {
        return Response.json({
          locals: {
            owner: 1,
            subscriber: false,
            patreon: false,
            subscriptionInfo: null,
          },
          user: {
            id: 1,
            name: 'Learner',
            email: 'learner@example.com',
            email_verified: true,
          },
          aiProviders: {
            offered: withdrawn ? ['anthropic'] : ['anthropic', 'openai'],
            chosen: null,
          },
        });
      }
      if (url.includes('users/ai-provider')) {
        withdrawn = true;
        return Response.json(
          { code: 'ai_provider_not_offered' },
          { status: 400 }
        );
      }
      if (url.includes('users/usage')) {
        return Response.json({
          cards_used: 12,
          cards_limit: 65,
          unlimited: false,
        });
      }
      return Response.json({}, { status: 404 });
    })
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={[path]}>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Account page session updates', () => {
  it('keeps the refusal visible after the session refresh removes the only alternative', async () => {
    openAccount();
    fireEvent.click(await screen.findByRole('radio', { name: 'OpenAI' }));
    await waitFor(() =>
      expect(
        screen.queryByRole('radiogroup', { name: 'AI provider' })
      ).toBeNull()
    );
    expect(
      screen.getByText(
        'That provider is no longer available. You’re still using Anthropic.'
      )
    ).toBeVisible();
  });

  it.each([
    ['verified', 'Email verified.'],
    ['email_changed', 'Email updated.'],
  ])(
    'dismisses the %s confirmation after returning to the account',
    async (key, message) => {
      openAccount(`/account?${key}=1`);
      expect(await screen.findByText(message)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
      await waitFor(() => expect(screen.queryByText(message)).toBeNull());
    }
  );
});
