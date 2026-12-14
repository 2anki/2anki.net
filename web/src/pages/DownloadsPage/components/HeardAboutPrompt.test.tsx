import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const answerHeardAbout = vi.fn();
const addHeardAboutDetail = vi.fn();

vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ answerHeardAbout, addHeardAboutDetail }),
}));

const mockTrack = vi.fn();

vi.mock('../../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

import { HeardAboutPrompt } from './HeardAboutPrompt';

const QUESTION = 'Where did you hear about 2anki?';

beforeEach(() => {
  answerHeardAbout.mockReset().mockResolvedValue(undefined);
  addHeardAboutDetail.mockReset().mockResolvedValue(undefined);
  mockTrack.mockClear();
});

describe('HeardAboutPrompt', () => {
  it('asks the question with every listed answer and counts the ask once', () => {
    render(<HeardAboutPrompt />);

    expect(screen.getByText(QUESTION)).toBeInTheDocument();
    for (const label of [
      'A friend or classmate',
      'A teacher or course page',
      'YouTube or TikTok',
      'A search',
      'An AI assistant',
      'Somewhere else',
    ]) {
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(
      mockTrack.mock.calls.filter(([name]) => name === 'heard_about_asked')
    ).toEqual([['heard_about_asked']]);
  });

  it('saves the answer on one tap and offers the optional line', async () => {
    render(<HeardAboutPrompt />);

    fireEvent.click(screen.getByRole('button', { name: 'YouTube or TikTok' }));

    expect(answerHeardAbout).toHaveBeenCalledWith('youtube_or_tiktok');
    expect(
      await screen.findByLabelText('Anything to add? (optional)')
    ).toBeInTheDocument();
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
  });

  it('sends the optional line after the answer is saved', async () => {
    render(<HeardAboutPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'A search' }));
    fireEvent.change(
      await screen.findByLabelText('Anything to add? (optional)'),
      { target: { value: 'looked for notion to anki' } }
    );

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Answer saved.')).toBeInTheDocument();
    expect(addHeardAboutDetail).toHaveBeenCalledWith(
      'looked for notion to anki'
    );
  });

  it('does not send an empty optional line', async () => {
    render(<HeardAboutPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'A search' }));
    await screen.findByLabelText('Anything to add? (optional)');

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Answer saved.')).toBeInTheDocument();
    expect(addHeardAboutDetail).not.toHaveBeenCalled();
  });

  it('offers a retry when the optional line fails to save', async () => {
    addHeardAboutDetail.mockRejectedValueOnce(new Error('offline'));
    render(<HeardAboutPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'A search' }));
    fireEvent.change(
      await screen.findByLabelText('Anything to add? (optional)'),
      { target: { value: 'a forum' } }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Answer saved.')).toBeInTheDocument();
    expect(addHeardAboutDetail).toHaveBeenCalledTimes(2);
  });

  it('closing records a final no-answer and hides the card', async () => {
    render(<HeardAboutPrompt />);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(answerHeardAbout).toHaveBeenCalledWith(null));
    expect(screen.queryByText(QUESTION)).not.toBeInTheDocument();
  });

  it('closing after an answer keeps the answer and sends nothing more', () => {
    render(<HeardAboutPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'A search' }));

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(answerHeardAbout.mock.calls).toEqual([['search']]);
    expect(addHeardAboutDetail).not.toHaveBeenCalled();
    expect(
      screen.queryByLabelText('Anything to add? (optional)')
    ).not.toBeInTheDocument();
  });
});
