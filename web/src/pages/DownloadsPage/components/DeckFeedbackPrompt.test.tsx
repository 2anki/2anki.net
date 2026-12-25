import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const submitEmojiFeedback = vi.fn();
const followUpEmojiFeedback = vi.fn();
const startPassCheckout = vi.fn();

vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    submitEmojiFeedback,
    followUpEmojiFeedback,
    startPassCheckout,
  }),
}));

const mockUseUserLocals = vi.fn();

vi.mock('../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

const mockTrack = vi.fn();

vi.mock('../../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

import {
  ANSWERED_SUPPRESSION_MS,
  DeckFeedbackPrompt,
  DISMISSED_SUPPRESSION_MS,
  HAPPY_SCORE_ASK_EVENT,
  isDeckFeedbackSuppressed,
  NEGATIVE_REASONS,
  tagComment,
} from './DeckFeedbackPrompt';

import { VISITOR_STATES } from '../../../test/visitorStates';

const SUPPRESSED_UNTIL_KEY = '2anki_deck_feedback_suppressed_until';

const freeUser = {
  data: {
    locals: { patreon: false, subscriber: false },
    user: { email: 'free@example.com' },
  },
};

beforeEach(() => {
  submitEmojiFeedback.mockReset();
  submitEmojiFeedback.mockResolvedValue(undefined);
  followUpEmojiFeedback.mockReset();
  followUpEmojiFeedback.mockResolvedValue(undefined);
  startPassCheckout.mockReset();
  mockTrack.mockClear();
  mockUseUserLocals.mockReturnValue(freeUser);
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe('DeckFeedbackPrompt', () => {
  it('shows the binary prompt by default', () => {
    render(<DeckFeedbackPrompt />);
    expect(
      screen.getByText('Did this deck come out right?')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Yes, it worked' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Something was off' })
    ).toBeInTheDocument();
  });

  it('opens the idea textarea when the user confirms the deck worked', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    expect(
      screen.getByLabelText(
        'Glad it came out right. Anything that would make it better?'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
  });

  it('posts rating 5 with the idea comment when the user fills the follow-up and sends', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.change(
      screen.getByLabelText(
        'Glad it came out right. Anything that would make it better?'
      ),
      { target: { value: 'add a tag to each card' } }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        5,
        'downloads/deck_done',
        'add a tag to each card',
        'free@example.com',
        undefined
      );
    });
    expect(await screen.findByText('Feedback received.')).toBeInTheDocument();
  });

  it('posts rating 5 with no comment when the user skips the idea follow-up', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        5,
        'downloads/deck_done',
        undefined,
        'free@example.com',
        undefined
      );
    });
    expect(await screen.findByText('Feedback received.')).toBeInTheDocument();
  });

  it('opens the follow-up textarea when the user reports a problem', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    expect(screen.getByLabelText('What went wrong?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip' })).toBeInTheDocument();
  });

  it('posts rating 1 with the comment when the user fills the follow-up and sends', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.change(screen.getByLabelText('What went wrong?'), {
      target: { value: 'images were missing' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        'downloads/deck_done',
        'images were missing',
        'free@example.com',
        undefined
      );
    });
    expect(
      await screen.findByText('We\u0027ll look at this deck.')
    ).toBeInTheDocument();
  });

  it('posts rating 1 with no comment when the user skips the follow-up', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        'downloads/deck_done',
        undefined,
        'free@example.com',
        undefined
      );
    });
    expect(
      await screen.findByText('We\u0027ll look at this deck.')
    ).toBeInTheDocument();
  });

  it('fires the ask event once when the prompt is shown', () => {
    render(<DeckFeedbackPrompt />);
    expect(mockTrack).toHaveBeenCalledTimes(1);
    expect(mockTrack).toHaveBeenCalledWith('happy_score_ask_shown', {
      job_id: null,
      upload_id: null,
    });
  });

  it('names the deck on the ask event so asks count once per deck', () => {
    render(<DeckFeedbackPrompt context={{ jobId: 12, uploadId: null }} />);
    expect(mockTrack).toHaveBeenCalledWith('happy_score_ask_shown', {
      job_id: 12,
      upload_id: null,
    });
  });

  it('tags the comment with the reason chip the user picked', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Wrong or missing cards' })
    );
    fireEvent.change(
      screen.getByRole('textbox', { name: 'What went wrong?' }),
      {
        target: { value: 'captions vanished' },
      }
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        'downloads/deck_done',
        '[wrong_or_missing_cards] captions vanished',
        'free@example.com',
        undefined
      );
    });
  });

  it('sends the reason tag alone when the user picks a chip and skips the text', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    const chip = screen.getByRole('button', { name: 'Empty deck' });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        'downloads/deck_done',
        '[empty_deck]',
        'free@example.com',
        undefined
      );
    });
  });

  it('shows no reason chips on the positive path', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    expect(
      screen.queryByRole('button', { name: 'Wrong or missing cards' })
    ).not.toBeInTheDocument();
  });

  it('suppresses for 90 days on dismiss and 180 days on an answer', async () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const { unmount } = render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByLabelText('Dismiss'));
    expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).toBe(
      String(now + DISMISSED_SUPPRESSION_MS)
    );
    unmount();
    localStorage.clear();
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(localStorage.getItem(SUPPRESSED_UNTIL_KEY)).toBe(
        String(now + ANSWERED_SUPPRESSION_MS)
      );
    });
    vi.restoreAllMocks();
  });

  it('tagComment trims, caps, and prefixes', () => {
    expect(tagComment(null, '  hi  ')).toBe('hi');
    expect(tagComment('other', '')).toBe('[other]');
    expect(tagComment('slow', 'x'.repeat(2500))).toHaveLength(
      '[slow] '.length + 2000
    );
  });

  it('writes the suppression timestamp on successful submit', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(isDeckFeedbackSuppressed()).toBe(true);
    });
  });

  it('shows a retry button when the submit fails', async () => {
    submitEmojiFeedback.mockRejectedValue(new Error('network'));
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(await screen.findByText("Couldn't send that.")).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Try again' })
    ).toBeInTheDocument();
  });

  it('renders nothing and records no ask when suppression exists as it opens', () => {
    localStorage.setItem(
      SUPPRESSED_UNTIL_KEY,
      String(Date.parse('2999-01-01T00:00:00Z'))
    );
    render(<DeckFeedbackPrompt context={{ jobId: 4 }} />);
    expect(screen.queryByText('Did this deck come out right?')).toBeNull();
    expect(mockTrack).not.toHaveBeenCalledWith(
      HAPPY_SCORE_ASK_EVENT,
      expect.anything()
    );
  });

  it('stays hidden on the next visit after an answer', async () => {
    const { unmount } = render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(await screen.findByText('Feedback received.')).toBeInTheDocument();
    unmount();

    render(<DeckFeedbackPrompt />);
    expect(screen.queryByText('Did this deck come out right?')).toBeNull();
  });

  it('isDeckFeedbackSuppressed returns false when no timestamp is stored', () => {
    expect(isDeckFeedbackSuppressed()).toBe(false);
  });

  it('isDeckFeedbackSuppressed returns false when timestamp is in the past', () => {
    localStorage.setItem(SUPPRESSED_UNTIL_KEY, String(Date.now() - 1000));
    expect(isDeckFeedbackSuppressed()).toBe(false);
  });

  it('isDeckFeedbackSuppressed returns true when timestamp is in the future', () => {
    localStorage.setItem(SUPPRESSED_UNTIL_KEY, String(Date.now() + 1000));
    expect(isDeckFeedbackSuppressed()).toBe(true);
  });
});

describe('DeckFeedbackPrompt — rating saved on the first tap', () => {
  const receipt = { id: 7, token: 'tok' };

  beforeEach(() => {
    submitEmojiFeedback.mockResolvedValue(receipt);
  });

  it('saves the rating the moment it is tapped, before any follow-up', async () => {
    render(<DeckFeedbackPrompt context={{ jobId: 3 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        5,
        'downloads/deck_done',
        undefined,
        undefined,
        { jobId: 3 }
      );
    });
    expect(mockTrack).toHaveBeenCalledWith('deck_feedback_tapped', {
      rating: 5,
    });
    await waitFor(() => expect(isDeckFeedbackSuppressed()).toBe(true));
  });

  it('saves a double tap once', () => {
    render(<DeckFeedbackPrompt />);
    const yes = screen.getByRole('button', { name: 'Yes, it worked' });
    fireEvent.click(yes);
    fireEvent.click(yes);
    expect(submitEmojiFeedback).toHaveBeenCalledTimes(1);
  });

  it('attaches the comment to the saved row instead of rating again', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.change(screen.getByLabelText('What went wrong?'), {
      target: { value: 'images were missing' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText("We'll look at this deck.")).toBeVisible();
    expect(submitEmojiFeedback).toHaveBeenCalledTimes(1);
    expect(followUpEmojiFeedback).toHaveBeenCalledWith(
      receipt,
      'images were missing',
      'free@example.com'
    );
  });

  it('adds nothing more when a saved rating is skipped without a reply address', async () => {
    mockUseUserLocals.mockReturnValue({ data: { locals: {}, user: null } });
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(await screen.findByText('Feedback received.')).toBeInTheDocument();
    expect(followUpEmojiFeedback).not.toHaveBeenCalled();
    expect(submitEmojiFeedback).toHaveBeenCalledTimes(1);
  });
});

describe('DeckFeedbackPrompt — reason for a low tap', () => {
  const reasonEvents = () =>
    mockTrack.mock.calls.filter(
      ([name]) => name === 'deck_feedback_reason_picked'
    );

  it('offers the five fixed reasons after a low tap', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    const labels = [
      'Wrong or missing cards',
      'Empty deck',
      'Too slow',
      'Hit a limit',
      'Something else',
    ];
    for (const name of labels) {
      expect(screen.getByRole('button', { name })).toHaveAttribute(
        'aria-pressed',
        'false'
      );
    }
    expect(NEGATIVE_REASONS.map((item) => item.tag)).toEqual([
      'wrong_or_missing_cards',
      'empty_deck',
      'slow',
      'limit',
      'other',
    ]);
  });

  it.each([
    ['Wrong or missing cards', 'wrong_or_missing_cards'],
    ['Empty deck', 'empty_deck'],
    ['Too slow', 'slow'],
    ['Hit a limit', 'limit'],
    ['Something else', 'other'],
  ])('records the %s reason the moment it is picked', (label, tag) => {
    render(<DeckFeedbackPrompt context={{ jobId: 12, uploadId: 4 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(reasonEvents()).toEqual([
      [
        'deck_feedback_reason_picked',
        { reason: tag, job_id: 12, upload_id: 4 },
      ],
    ]);
  });

  it('keeps the picked reason when the user closes the card instead of sending', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hit a limit' }));
    fireEvent.click(screen.getByLabelText('Dismiss'));
    expect(reasonEvents()).toEqual([
      [
        'deck_feedback_reason_picked',
        { reason: 'limit', job_id: null, upload_id: null },
      ],
    ]);
    expect(followUpEmojiFeedback).not.toHaveBeenCalled();
  });

  it('records no free text with the reason', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.change(screen.getByLabelText('What went wrong?'), {
      target: { value: 'my private notes' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Too slow' }));
    expect(JSON.stringify(reasonEvents())).not.toContain('my private notes');
  });

  it('records nothing when the user unpicks a reason', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    const chip = screen.getByRole('button', { name: 'Empty deck' });
    fireEvent.click(chip);
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(reasonEvents()).toHaveLength(1);
  });

  it('records no reason when the user skips without picking one', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(
      await screen.findByText("We'll look at this deck.")
    ).toBeInTheDocument();
    expect(reasonEvents()).toEqual([]);
  });

  it('records no reason on the positive path', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    expect(
      screen.queryByRole('button', { name: 'Too slow' })
    ).not.toBeInTheDocument();
    expect(reasonEvents()).toEqual([]);
  });

  it.each(VISITOR_STATES.map((state) => [state.name, state] as const))(
    'records the picked reason for %s',
    (_name, state) => {
      mockUseUserLocals.mockReturnValue({ data: state.userLocals });
      render(<DeckFeedbackPrompt context={{ jobId: 9 }} />);
      fireEvent.click(
        screen.getByRole('button', { name: 'Something was off' })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Empty deck' }));
      expect(reasonEvents()).toEqual([
        [
          'deck_feedback_reason_picked',
          { reason: 'empty_deck', job_id: 9, upload_id: null },
        ],
      ]);
    }
  );

  it('records a reason once when the user unpicks and picks it again', () => {
    render(<DeckFeedbackPrompt context={{ jobId: 9 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Empty deck' }));
    fireEvent.click(screen.getByRole('button', { name: 'Empty deck' }));
    fireEvent.click(screen.getByRole('button', { name: 'Empty deck' }));
    expect(reasonEvents()).toHaveLength(1);
  });
});

describe('DeckFeedbackPrompt — no upsell after feedback', () => {
  it('thanks a free user without a pass pitch after a positive rating', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(await screen.findByText('Feedback received.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Get Day Pass' })
    ).not.toBeInTheDocument();
    expect(mockTrack).not.toHaveBeenCalledWith(
      'paywall_shown',
      expect.objectContaining({ surface: 'deck_feedback_sent' })
    );
  });
});

describe('DeckFeedbackPrompt — email and conversion context', () => {
  it('pre-fills the email field with the signed-in address', () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    expect(screen.getByLabelText('Email (optional)')).toHaveValue(
      'free@example.com'
    );
  });

  it('leaves the email empty for an anonymous visitor and posts no email', async () => {
    mockUseUserLocals.mockReturnValue({ data: { locals: {}, user: null } });
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    expect(screen.getByLabelText('Email (optional)')).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        5,
        'downloads/deck_done',
        undefined,
        undefined,
        undefined
      );
    });
  });

  it('sends the cleared email as undefined', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, it worked' }));
    fireEvent.change(screen.getByLabelText('Email (optional)'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        5,
        'downloads/deck_done',
        undefined,
        undefined,
        undefined
      );
    });
  });

  it('passes the rated conversion context through to the API', async () => {
    render(
      <DeckFeedbackPrompt
        context={{ jobId: 7, uploadId: null, inputFormat: 'notion' }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    await waitFor(() => {
      expect(submitEmojiFeedback).toHaveBeenCalledWith(
        1,
        'downloads/deck_done',
        undefined,
        'free@example.com',
        { jobId: 7, uploadId: null, inputFormat: 'notion' }
      );
    });
  });

  it('offers a next step and a reply line after a negative rating with an email', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(
      await screen.findByText('We\u0027ll look at this deck.')
    ).toBeInTheDocument();
    expect(
      screen.getByText("We'll reply to free@example.com.")
    ).toBeInTheDocument();
  });

  it('shows the next step but no reply line when the email is cleared', async () => {
    render(<DeckFeedbackPrompt />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.change(screen.getByLabelText('Email (optional)'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(
      await screen.findByText('We\u0027ll look at this deck.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/We'll reply to/)).not.toBeInTheDocument();
  });
});
