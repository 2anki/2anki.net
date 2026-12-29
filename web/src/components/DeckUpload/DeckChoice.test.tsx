import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';

import DeckChoice from './DeckChoice';

describe('DeckChoice Hotjar suppression', () => {
  it('suppresses the deck names it offers', () => {
    render(
      <DeckChoice
        decks={['synthetic-one.apkg', 'synthetic-two.apkg']}
        actionLabel="Export this deck"
        onChoose={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(
      screen.getByLabelText('synthetic-one').closest('[data-hj-suppress]')
    ).not.toBeNull();
  });
});
