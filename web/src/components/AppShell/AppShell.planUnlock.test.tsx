import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

import { AppShell } from './AppShell';

const TITLE = 'Unlock your plan';

function mockPlanUnlock() {
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      locked: true,
      email: 'payer@example.com',
      methods: ['email'],
    }),
  })) as unknown as typeof fetch;
}

const planUnlockReads = () =>
  vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([url]) => String(url).includes('plan-unlock'));

function renderShell(
  path: string,
  isLoggedIn: boolean,
  emailVerified: boolean | undefined
) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={[path]}>
        <AppShell
          isLoggedIn={isLoggedIn}
          email="payer@example.com"
          emailVerified={emailVerified}
          locals={{ patreon: false, subscriber: false }}
          features={{ kiUI: false, ops: false }}
        >
          <div>page</div>
        </AppShell>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('AppShell plan unlock prompt', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it.each([
    '/upload',
    '/notion',
    '/pricing',
    '/account',
    '/limit',
    '/downloads',
  ])(
    'shows the prompt to an unconfirmed signed-in account on %s',
    async (path) => {
      mockPlanUnlock();
      renderShell(path, true, false);

      expect(await screen.findByText(TITLE)).toBeInTheDocument();
    }
  );

  it.each([
    ['a confirmed account', true, true],
    ['an account whose state has not loaded', true, undefined],
    [
      'a signed-out visitor, whose locals read email_verified false',
      false,
      false,
    ],
  ])(
    'never asks the server for %s',
    async (_who, isLoggedIn, emailVerified) => {
      mockPlanUnlock();
      renderShell('/upload', isLoggedIn, emailVerified);

      await screen.findByText('page');
      await waitFor(() => expect(planUnlockReads()).toHaveLength(0));
      expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    }
  );
});
