import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import PricingPreviewPage from './PricingPreviewPage';

describe('PricingPreviewPage', () => {
  it('renders every entitlement state and the section below the decision', () => {
    const { container } = render(
      <MemoryRouter>
        <PricingPreviewPage />
      </MemoryRouter>
    );

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Pricing — proposed redesign',
      })
    ).toBeInTheDocument();
    expect(
      container.querySelector('[data-preview="below-the-decision"]')
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    ).toEqual(
      expect.arrayContaining([
        'Anonymous visitor',
        'Signed-in free user',
        'Active Semester Pass holder',
        'Stripe subscriber',
        'Legacy-rate subscriber',
        'Apple-billed subscriber',
        'Lifetime holder',
        'Below the decision',
      ])
    );
  });
});
