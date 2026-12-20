import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it } from 'vitest';

import { ComparisonTable } from './ComparisonTable';

describe('ComparisonTable roles that survive the phone block layout', () => {
  it('gives every feature row one row header and a cell per plan', () => {
    render(<ComparisonTable unlimitedMonthlyPrice="$7.99" />);

    const featureRows = screen
      .getAllByRole('row')
      .filter((row) => within(row).queryByRole('rowheader') != null);

    expect(featureRows.length).toBeGreaterThan(0);
    for (const row of featureRows) {
      expect(within(row).getAllByRole('rowheader')).toHaveLength(1);
      expect(within(row).getAllByRole('cell')).toHaveLength(3);
    }
  });
});
