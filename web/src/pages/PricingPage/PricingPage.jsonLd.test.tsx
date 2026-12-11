import { render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import PricingPage from './PricingPage';
import {
  SCRIPT_BREAKOUT,
  liveElementCount,
  liveScriptCount,
  reparseRenderedDocument,
} from '../../test/structuredDataScripts';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    startPassCheckout: vi.fn(),
    startUnlimitedCheckout: vi.fn(),
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  }),
}));

vi.mock('../../lib/backend/getSubscriptionStatus', () => ({
  getSubscriptionStatus: vi.fn().mockResolvedValue({ subscriptions: [] }),
}));

vi.mock('../../lib/backend/getPassPricing', async () => {
  const { SCRIPT_BREAKOUT: breakout } =
    await import('../../test/structuredDataScripts');
  return {
    getPassPricing: vi.fn().mockResolvedValue({
      passes: { '24h': { amount: 1, currency: 'usd', display: breakout } },
    }),
  };
});

vi.mock('../../components/TopMessage/TopMessage', () => ({
  default: () => null,
}));

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/hooks/useCardUsage', () => ({
  useCardUsage: () => null,
}));

type PricingProps = Parameters<typeof PricingPage>[0];

const ARRIVALS = [
  ['the sellers-first arm', '/pricing'],
  ['the mcp-day-first arm from a connector', '/pricing/?ref=mcp'],
] as const;

const VISITORS: ReadonlyArray<readonly [string, PricingProps]> = [
  ['a signed-out visitor', { isLoggedIn: false }],
  [
    'a signed-in free visitor',
    {
      isLoggedIn: true,
      entitlement: { subscriber: false, patreon: false },
    },
  ],
  [
    'a Pro subscriber',
    {
      isLoggedIn: true,
      entitlement: { subscriber: true, planSource: 'stripe' },
    },
  ],
  [
    'a pass holder',
    {
      isLoggedIn: true,
      entitlement: {
        subscriber: true,
        passKind: '120d',
        passExpiresAt: '2999-01-01T00:00:00.000Z',
      },
    },
  ],
  [
    'an Auto Sync subscriber',
    {
      isLoggedIn: true,
      entitlement: { subscriber: true, planSource: 'stripe', passKind: null },
    },
  ],
];

const CASES = ARRIVALS.flatMap(([arm, path]) =>
  VISITORS.map(([visitor, props]) => [arm, visitor, path, props] as const)
);

function renderPricingPage(path: string, props: PricingProps) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <PricingPage {...props} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('PricingPage FAQ structured data', () => {
  it.each(CASES)(
    'keeps a closing script tag in a price inert on %s for %s',
    async (_arm, _visitor, path, props) => {
      renderPricingPage(path, props);
      await waitFor(() =>
        expect(
          document.querySelector('script[type="application/ld+json"]')
            ?.textContent
        ).toContain('__breakout')
      );
      const reparsed = reparseRenderedDocument();

      expect(reparsed.structuredData).toHaveLength(1);
      expect(reparsed.structuredData[0]).toMatchObject({
        '@type': 'FAQPage',
        mainEntity: expect.arrayContaining([
          expect.objectContaining({
            acceptedAnswer: expect.objectContaining({
              text: expect.stringContaining(SCRIPT_BREAKOUT),
            }),
          }),
        ]),
      });
      expect(reparsed.otherScriptCount).toBe(liveScriptCount() - 1);
      expect(reparsed.elementCount).toBe(liveElementCount());
    }
  );
});
