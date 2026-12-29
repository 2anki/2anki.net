import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it } from 'vitest';

import {
  dismissLastDeckGoneAtSignIn,
  reportLastDeckGoneAtSignIn,
  resetLastDeckStoreForTests,
} from '../../../../lib/upload/lastDeck';
import { LastDeckGoneNotice } from './LastDeckGoneNotice';

const GONE_LINE =
  "Your last deck, Biology, was no longer stored, so it isn't in My decks. Upload the file again to add it.";

describe('LastDeckGoneNotice', () => {
  afterEach(() => {
    resetLastDeckStoreForTests();
  });

  it('shows nothing while no deck was lost at sign-in', () => {
    const { container } = render(<LastDeckGoneNotice />);

    expect(container).toBeEmptyDOMElement();
  });

  it('names the deck that could not move and asks for the file again', () => {
    reportLastDeckGoneAtSignIn('Biology.apkg');

    render(<LastDeckGoneNotice />);

    expect(screen.getByRole('status')).toHaveTextContent(GONE_LINE);
  });

  it('appears when the move answers after the page is already showing', () => {
    render(<LastDeckGoneNotice />);

    act(() => reportLastDeckGoneAtSignIn('Biology.apkg'));

    expect(screen.getByRole('status')).toHaveTextContent(GONE_LINE);
  });

  it('keeps the deck name out of session recordings', () => {
    reportLastDeckGoneAtSignIn('Biology.apkg');

    render(<LastDeckGoneNotice />);

    expect(screen.getByText('Biology')).toHaveAttribute('data-hj-suppress');
  });

  it('goes away once dismissed', () => {
    reportLastDeckGoneAtSignIn('Biology.apkg');
    render(<LastDeckGoneNotice />);

    act(() => dismissLastDeckGoneAtSignIn());

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
