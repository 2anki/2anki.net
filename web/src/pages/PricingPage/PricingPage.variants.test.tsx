import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import PricingPage from './PricingPage';
import { track } from '../../lib/analytics/track';
import type { PricingOrder } from '../../lib/hooks/usePricingOrderVariant';

const mockStartPassCheckout = vi.fn();
const mockStartUnlimitedCheckout = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    startPassCheckout: mockStartPassCheckout,
    startUnlimitedCheckout: mockStartUnlimitedCheckout,
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  }),
}));

vi.mock('../../lib/backend/getSubscriptionStatus', () => ({
  getSubscriptionStatus: vi.fn().mockResolvedValue({ subscriptions: [] }),
}));

vi.mock('../../components/TopMessage/TopMessage', () => ({
  default: () => null,
}));

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/hooks/useCardUsage', () => ({
  useCardUsage: () => null,
}));

const { mockPricingVariant } = vi.hoisted(() => ({
  mockPricingVariant: { current: 'sellers-first' as PricingOrder },
}));

vi.mock('../../lib/hooks/usePricingOrderVariant', () => ({
  usePricingOrderVariant: () => mockPricingVariant.current,
}));

const PLAN_NAMES = new Set(['Day Pass', 'Week Pass', 'Semester Pass', 'Pro']);

interface VariantExpectation {
  variant: PricingOrder;
  order: string[];
  featured: string;
}

const VARIANTS: VariantExpectation[] = [
  {
    variant: 'passes-first',
    order: ['Day Pass', 'Week Pass', 'Semester Pass', 'Pro'],
    featured: 'Pro',
  },
  {
    variant: 'unlimited-first',
    order: ['Pro', 'Day Pass', 'Week Pass', 'Semester Pass'],
    featured: 'Pro',
  },
  {
    variant: 'minimal',
    order: ['Day Pass', 'Week Pass', 'Semester Pass', 'Pro'],
    featured: 'Pro',
  },
  {
    variant: 'semester-first',
    order: ['Semester Pass', 'Week Pass', 'Day Pass', 'Pro'],
    featured: 'Semester Pass',
  },
  {
    variant: 'sellers-first',
    order: ['Semester Pass', 'Pro', 'Day Pass', 'Week Pass'],
    featured: 'Semester Pass',
  },
  {
    variant: 'mcp-day-first',
    order: ['Day Pass', 'Pro', 'Week Pass', 'Semester Pass'],
    featured: 'Day Pass',
  },
];

const PASSES = [
  { name: /^Get Day Pass · /, kind: '24h', plan: 'day_pass' },
  { name: /^Get Week Pass · /, kind: '7d', plan: 'week_pass' },
  { name: /^Get Semester Pass · /, kind: '120d', plan: 'semester_pass' },
] as const;

function renderPricing(isLoggedIn: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/pricing']}>
        <PricingPage isLoggedIn={isLoggedIn} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function planCards() {
  return screen
    .getAllByRole('heading', { level: 3 })
    .filter((heading) => PLAN_NAMES.has(heading.textContent ?? ''))
    .map((heading) => {
      const card = heading.parentElement?.parentElement;
      if (card == null) throw new Error('plan card not found');
      return { name: heading.textContent ?? '', card };
    });
}

function connectorArgs(variant: PricingOrder) {
  return variant === 'mcp-day-first' ? [{}] : [];
}

beforeEach(() => {
  vi.mocked(track).mockClear();
  mockStartPassCheckout.mockReset();
  mockStartUnlimitedCheckout.mockReset();
  mockStartPassCheckout.mockResolvedValue({ status: 'error' });
  mockStartUnlimitedCheckout.mockResolvedValue({ status: 'error' });
});

describe.each(VARIANTS)(
  'PricingPage $variant order',
  ({ variant, order, featured }) => {
    beforeEach(() => {
      mockPricingVariant.current = variant;
    });

    it('keeps its plan order', () => {
      renderPricing(false);
      expect(planCards().map(({ name }) => name)).toEqual(order);
    });

    it('features one plan and keeps every buy button filled', () => {
      renderPricing(false);
      const cards = planCards();
      expect(
        cards
          .filter(({ card }) => card.className.includes('cardPro'))
          .map(({ name }) => name)
      ).toEqual([featured]);
      const outlined = cards.filter(({ card }) => {
        const button = card.querySelector('button:not([role="radio"])');
        return (button?.className ?? '').includes('cardButtonOutline');
      });
      expect(outlined).toEqual([]);
    });

    it('reports paywall_shown once with the variant', () => {
      renderPricing(false);
      expect(track).toHaveBeenCalledWith('paywall_shown', {
        surface: 'pricing_page',
        variant,
      });
      expect(
        vi.mocked(track).mock.calls.filter(([name]) => name === 'paywall_shown')
      ).toHaveLength(1);
    });

    it.each(PASSES)(
      'sends a $plan click to the same event and checkout',
      async ({ name, kind, plan }) => {
        renderPricing(true);
        fireEvent.click(screen.getByRole('button', { name }));
        expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
          surface: 'pricing_page',
          plan,
          variant,
        });
        await waitFor(() =>
          expect(mockStartPassCheckout).toHaveBeenCalledWith(
            kind,
            variant,
            'pricing_page',
            ...connectorArgs(variant)
          )
        );
      }
    );

    it('sends a Pro click to the same event and checkout', async () => {
      renderPricing(true);
      fireEvent.click(
        screen.getByRole('button', { name: 'Get Pro — billed monthly' })
      );
      expect(track).toHaveBeenCalledWith('paywall_upgrade_clicked', {
        surface: 'pricing_page',
        plan: 'unlimited',
        variant,
      });
      await waitFor(() =>
        expect(mockStartUnlimitedCheckout).toHaveBeenCalledWith(
          'month',
          variant,
          'pricing_page',
          false,
          ...connectorArgs(variant)
        )
      );
    });
  }
);
