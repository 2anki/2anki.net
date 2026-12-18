import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    submitEmojiFeedback: vi.fn().mockResolvedValue(undefined),
    followUpEmojiFeedback: vi.fn().mockResolvedValue(undefined),
    startPassCheckout: vi.fn(),
  }),
}));

vi.mock('../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: {
      locals: { patreon: false, subscriber: false },
      user: { email: 'free@example.com' },
    },
  }),
}));

const mockTrack = vi.fn();

vi.mock('../../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

import { DeckFeedbackPrompt } from './DeckFeedbackPrompt';

describe('DeckFeedbackPrompt reason event by deck source', () => {
  beforeEach(() => {
    mockTrack.mockClear();
    localStorage.clear();
  });

  it('records an uploaded file with its upload id and no job id', () => {
    render(<DeckFeedbackPrompt context={{ uploadId: 4 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Empty deck' }));
    expect(mockTrack).toHaveBeenCalledWith('deck_feedback_reason_picked', {
      reason: 'empty_deck',
      job_id: null,
      upload_id: 4,
    });
  });

  it('records a Notion job with its job id and no upload id', () => {
    render(<DeckFeedbackPrompt context={{ jobId: 12 }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Something was off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Empty deck' }));
    expect(mockTrack).toHaveBeenCalledWith('deck_feedback_reason_picked', {
      reason: 'empty_deck',
      job_id: 12,
      upload_id: null,
    });
  });
});
