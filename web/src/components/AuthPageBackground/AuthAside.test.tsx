import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it } from 'vitest';
import { AuthPageBackground } from './index';
import { SignUpBenefits } from './AuthAside';
import { ExampleCard } from '../ExampleCard/ExampleCard';

describe('SignUpBenefits', () => {
  it('states the free monthly cap against the no-account cap', () => {
    render(<SignUpBenefits />);
    expect(
      screen.getByText((_, node) =>
        node?.tagName === 'P'
          ? node.textContent === '100 cards a month instead of 21'
          : false
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Without an account, a conversion stops at 21 cards/)
    ).toBeInTheDocument();
  });

  it('names what the account gives under its own heading', () => {
    render(<SignUpBenefits />);
    expect(
      screen.getByRole('complementary', { name: 'With a free account' })
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
  });

  it('keeps the generic example card beside the sign-up form', () => {
    render(<SignUpBenefits />);
    expect(
      screen.getByRole('figure', { name: 'An example card' })
    ).toHaveTextContent('Which nerve supplies the deltoid?');
  });
});

describe('AuthPageBackground', () => {
  it('loads no photo and shows no photo credit', () => {
    const { container } = render(
      <AuthPageBackground aside={<ExampleCard />}>
        <p>form</p>
      </AuthPageBackground>
    );
    expect(container.querySelector('[style*="unsplash"]')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Unsplash' })).toBeNull();
    expect(screen.getByText('form')).toBeInTheDocument();
    expect(screen.getByRole('figure')).toBeInTheDocument();
  });

  it('centres the form in a single column when there is no aside', () => {
    const { container } = render(
      <AuthPageBackground>
        <p>form</p>
      </AuthPageBackground>
    );
    expect(screen.getByText('form')).toBeInTheDocument();
    expect(container.querySelector('[class*="aside"]')).toBeNull();
    expect(container.querySelector('[class*="gridSingle"]')).not.toBeNull();
  });

  it('keeps the two-column grid when an aside is given', () => {
    const { container } = render(
      <AuthPageBackground aside={<SignUpBenefits />}>
        <p>form</p>
      </AuthPageBackground>
    );
    expect(
      screen.getByRole('complementary', { name: 'With a free account' })
    ).toBeInTheDocument();
    expect(container.querySelector('[class*="gridSingle"]')).toBeNull();
  });
});
