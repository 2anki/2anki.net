import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../lib/i18n';
import { AiCreditsState } from '../../../lib/hooks/useAiCredits';

vi.mock('../../../lib/hooks/useAiCredits', () => ({
  useAiCredits: vi.fn(),
}));

vi.mock('../../../lib/hooks/useAiGift', () => ({
  useAiGift: vi.fn(() => null),
}));

vi.mock('../utils/formatLongDate', () => ({
  formatLongDate: vi.fn(() => '18 November 2026'),
}));

import { useAiCredits } from '../../../lib/hooks/useAiCredits';
import { PlanDetails } from './PlanDetails';

const mockHook = vi.mocked(useAiCredits);

const pausedState: AiCreditsState = {
  credits: 180,
  used: 70,
  allowance: 0,
  usable: false,
  windowEnd: '2026-11-18T00:00:00.000Z',
  resets: 'pass',
};

describe('PlanDetails', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    mockHook.mockReset();
  });

  it('shows the paused pack line in the free/lapsed branch', () => {
    mockHook.mockReturnValue(pausedState);
    render(<PlanDetails plan="free" />);
    expect(screen.getByText(/180 AI credits, paused/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toBeInTheDocument();
  });

  it('renders no paused line for a free user without pack credits', () => {
    mockHook.mockReturnValue({ ...pausedState, credits: 0 });
    render(<PlanDetails plan="free" />);
    expect(screen.queryByText(/paused/)).toBeNull();
    expect(screen.getByRole('link', { name: 'See plans' })).toBeInTheDocument();
  });

  it('names the Pro plan without saying Premium or Unlimited', () => {
    mockHook.mockReturnValue(null);
    render(<PlanDetails plan="pro" />);
    expect(screen.getByText('Pro')).toBeInTheDocument();
    expect(screen.queryByText(/Premium/i)).toBeNull();
    expect(screen.queryByText(/Unlimited/i)).toBeNull();
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
  });

  it('names the Auto Sync plan', () => {
    mockHook.mockReturnValue(null);
    render(<PlanDetails plan="autoSync" />);
    expect(screen.getByText('Auto Sync')).toBeInTheDocument();
  });

  it('keeps the Lifetime plan name', () => {
    mockHook.mockReturnValue(null);
    render(<PlanDetails plan="lifetime" />);
    expect(screen.getByText('Lifetime')).toBeInTheDocument();
  });

  it('names a Week Pass and shows its end with the time in the reader zone', () => {
    const originalZone = process.env.TZ;
    process.env.TZ = 'Europe/Berlin';
    mockHook.mockReturnValue(null);
    render(
      <PlanDetails plan="weekPass" passExpiresAt="2026-11-18T00:00:00.000Z" />
    );
    process.env.TZ = originalZone;
    expect(screen.getByText('Week Pass')).toBeInTheDocument();
    expect(
      screen.getByText('Ends November 18, 2026 at 1:00 AM')
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
  });

  it('shows a failed payment instead of Free', () => {
    mockHook.mockReturnValue(null);
    render(<PlanDetails plan="pastDue" />);
    expect(screen.getByText('Payment failed')).toBeInTheDocument();
    expect(screen.queryByText('Free')).toBeNull();
    expect(screen.queryByText('100 cards per month.')).toBeNull();
    expect(screen.queryByRole('link', { name: 'See plans' })).toBeNull();
  });

  it('shows the personal monthly limit, even when usage exceeds it', () => {
    mockHook.mockReturnValue(null);
    render(
      <PlanDetails
        plan="free"
        usage={{ cards_used: 76, cards_limit: 65, unlimited: false }}
      />
    );
    expect(screen.getByText(/65 cards this month/)).toHaveTextContent(
      '76 / 65 cards this month'
    );
    expect(screen.queryByText('100 cards per month.')).toBeNull();
  });

  it.each([null, { cards_used: 12, cards_limit: 100, unlimited: true }])(
    'does not invent a limit when usage is unavailable or unlimited (%j)',
    (usage) => {
      mockHook.mockReturnValue(null);
      render(<PlanDetails plan="free" usage={usage} />);
      expect(screen.queryByText(/cards (this|per) month/)).toBeNull();
      expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute(
        'href',
        '/pricing/'
      );
    }
  );
});
