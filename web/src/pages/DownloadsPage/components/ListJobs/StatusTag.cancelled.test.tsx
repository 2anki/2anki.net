import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../../../../lib/i18n';
import listStyles from './ListJobs.module.css';
import { StatusTag } from './StatusTag';

describe('StatusTag for a cancelled job', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('shows the Cancelled label, not Done', () => {
    render(<StatusTag status="cancelled" />);
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
    expect(screen.queryByText('Done')).not.toBeInTheDocument();
  });

  it('uses the danger style', () => {
    render(<StatusTag status="cancelled" />);
    expect(screen.getByText('Cancelled')).toHaveClass(listStyles.statusDanger);
  });
});
