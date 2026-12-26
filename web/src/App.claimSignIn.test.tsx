import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';

vi.mock('./pages/PricingPage', () => new Promise<never>(() => undefined));

const currentAddress = () =>
  `${globalThis.location.pathname}${globalThis.location.search}`;

describe('opening a claim link while signed out', () => {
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
    ['a subscription claim', '/account/claim?token=signed-out-token'],
    ['a pass claim', '/account/claim?token=signed-out-token&kind=pass'],
  ])(
    'sends %s to sign in without the token in the address',
    async (_label, path) => {
      globalThis.history.replaceState(null, '', path);

      render(<App />);

      await waitFor(
        () => {
          expect(currentAddress()).toBe('/login?redirect=%2Faccount%2Fclaim');
        },
        { timeout: 15000 }
      );
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/claim/confirm'),
        expect.objectContaining({
          body: JSON.stringify({ token: 'signed-out-token' }),
        })
      );
    },
    20000
  );
});
