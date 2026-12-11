import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MonthlyLimitPartialNotice } from './MonthlyLimitPartialNotice';
import { track } from '../../../lib/analytics/track';

vi.mock('../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

function renderNotice(props: {
  cardsDelivered: number;
  cardsHeldBack: number;
  limit: number;
  deckCap?: number | null;
}) {
  return render(
    <MemoryRouter>
      <MonthlyLimitPartialNotice {...props} />
    </MemoryRouter>
  );
}

describe('MonthlyLimitPartialNotice', () => {
  beforeEach(() => {
    vi.mocked(track).mockClear();
  });

  it('names the delivered count, limit, and held-back count', () => {
    renderNotice({ cardsDelivered: 100, cardsHeldBack: 25, limit: 100 });
    expect(screen.getByText(/100/)).toBeInTheDocument();
    expect(screen.getByText(/25/)).toBeInTheDocument();
  });

  it('names the per-deck cap of a throwaway-email deck, not the monthly cards', () => {
    renderNotice({
      cardsDelivered: 21,
      cardsHeldBack: 9,
      limit: 100,
      deckCap: 21,
    });

    expect(
      screen.getByText(
        'Your deck has the first 21 cards. 9 more cards are ready.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/convert up to 21 cards at once/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Change your email' })
    ).toHaveAttribute('href', '/account');
    expect(screen.queryByText(/monthly cards/)).toBeNull();
  });

  it('links to the pricing page', () => {
    renderNotice({ cardsDelivered: 100, cardsHeldBack: 25, limit: 100 });
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', '/pricing/?source=card-limit-partial');
  });

  it('names passes and Pro in the link, not an upgrade for unlimited cards', () => {
    renderNotice({ cardsDelivered: 100, cardsHeldBack: 25, limit: 100 });
    expect(
      screen.getByRole('link', { name: 'see passes and Pro' })
    ).toBeInTheDocument();
    expect(screen.queryByText(/upgrade for unlimited/i)).toBeNull();
  });

  it('fires the paywall usage event on mount', () => {
    renderNotice({ cardsDelivered: 100, cardsHeldBack: 25, limit: 100 });
    expect(track).toHaveBeenCalledWith('paywall_shown', {
      surface: 'card_limit_partial_notice',
    });
  });
});
