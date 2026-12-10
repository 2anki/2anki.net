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
});
