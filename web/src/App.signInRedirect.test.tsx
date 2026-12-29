import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

vi.mock('./pages/PricingPage', () => new Promise<never>(() => undefined));

const currentAddress = () =>
  `${globalThis.location.pathname}${globalThis.location.search}`;

const loginReturningTo = (target: string) =>
  `/login?redirect=${encodeURIComponent(target)}`;

describe('opening an old link with a page title or search while signed out', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ message: 'Authentication required' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.history.replaceState(null, '', '/');
  });

  it.each([
    ['a Notion search', '/notion?q=Organic%20Chemistry', '/notion'],
    [
      'a rules page',
      '/rules/page-123?title=Organic%20Chemistry&returnTo=%2Ffavorites',
      '/rules/page-123?returnTo=%2Ffavorites',
    ],
  ])(
    'sends %s to sign in without the term in the address',
    async (_label, path, expectedTarget) => {
      globalThis.history.replaceState(null, '', path);

      render(<App />);

      await waitFor(
        () => {
          expect(currentAddress()).toBe(loginReturningTo(expectedTarget));
        },
        { timeout: 15000 }
      );
    },
    20000
  );

  it('keeps the rest of the address for a link with no term', async () => {
    globalThis.history.replaceState(null, '', '/downloads?page=2');

    render(<App />);

    await waitFor(
      () => {
        expect(currentAddress()).toBe(loginReturningTo('/downloads?page=2'));
      },
      { timeout: 15000 }
    );
  }, 20000);
});
