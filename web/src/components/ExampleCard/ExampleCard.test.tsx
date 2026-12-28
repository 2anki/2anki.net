import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it } from 'vitest';
import { ExampleCard } from './ExampleCard';

describe('ExampleCard', () => {
  it('draws an example card with a front and a back', () => {
    render(<ExampleCard />);
    const card = screen.getByRole('figure', { name: 'An example card' });
    expect(card).toHaveTextContent('Which nerve supplies the deltoid?');
    expect(card).toHaveTextContent('Axillary nerve (C5, C6)');
  });

  it('draws the card it is given in place of the default one', () => {
    render(
      <ExampleCard
        content={{
          deck: 'Chemistry::Elements',
          noteType: 'Basic (and reversed card)',
          front: 'Fe',
          back: 'Iron',
          extra: 'Atomic number 26.',
        }}
      />
    );
    const card = screen.getByRole('figure', { name: 'An example card' });
    expect(card).toHaveTextContent('Chemistry::Elements');
    expect(card).toHaveTextContent('Basic (and reversed card)');
    expect(card).toHaveTextContent('Atomic number 26.');
    expect(card).not.toHaveTextContent('Which nerve supplies the deltoid?');
  });
});
