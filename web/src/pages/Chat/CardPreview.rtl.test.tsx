import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import CardPreview from './CardPreview';

describe('CardPreview text direction', () => {
  it('lets the front and back of a card follow their own script', () => {
    render(
      <CardPreview
        cards={[{ front: 'What is 2+2?', back: 'Four' }]}
        onSave={() => undefined}
      />
    );
    expect(
      screen.getByText('What is 2+2?', { exact: false }).getAttribute('dir')
    ).toBe('auto');
    expect(screen.getByText('Four', { exact: false }).getAttribute('dir')).toBe(
      'auto'
    );
  });

  it('lets a multiple-choice stem follow its own script', () => {
    render(
      <CardPreview
        cards={[
          {
            front: 'Which is prime?',
            back: '',
            options: ['4', '7'],
            correctIndex: 1,
          },
        ]}
      />
    );
    expect(screen.getByText('Which is prime?').getAttribute('dir')).toBe(
      'auto'
    );
  });
});
