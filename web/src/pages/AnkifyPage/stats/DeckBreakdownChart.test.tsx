import { render } from '@testing-library/react';
import '@testing-library/jest-dom';

import DeckBreakdownChart from './DeckBreakdownChart';

describe('DeckBreakdownChart Hotjar suppression', () => {
  test('suppresses the chart that labels bars with deck names', () => {
    const { container } = render(
      <DeckBreakdownChart
        decks={[
          {
            fullName: 'Synthetic::Deck',
            name: 'Deck',
            depth: 1,
            new: 1,
            learning: 2,
            review: 3,
            total: 6,
          },
        ]}
      />
    );

    expect(
      container.querySelector(
        '[data-hj-suppress] .recharts-responsive-container'
      )
    ).not.toBeNull();
  });
});
