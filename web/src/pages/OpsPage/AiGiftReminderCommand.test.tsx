import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';

import AiGiftReminderCommand from './AiGiftReminderCommand';

const PREVIEW = {
  subject: 'Your 100 free AI credits end on 4 December',
  text: 'You still have 100 free AI credits on 2anki.',
  html: '<p>You still have 100 free AI credits on 2anki.</p>',
};

const RESULT = {
  count: 12,
  failed: 0,
  unconfirmed: 0,
  notAttempted: 0,
  suppressed: 1,
  paying: 2,
  alreadyRunning: false,
  refused: null,
  preview: null,
};

function mockFetch(handler: (url: string) => unknown) {
  globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => handler(url),
  }));
}

const previewThenSendHandler = (url: string) =>
  url.includes('dryRun=true')
    ? { ...RESULT, dryRun: true, preview: PREVIEW }
    : { ...RESULT, dryRun: false };

describe('AiGiftReminderCommand', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  test('keeps the send locked until a preview finds recipients', () => {
    mockFetch(previewThenSendHandler);
    render(<AiGiftReminderCommand />);

    expect(
      screen.getByRole('button', { name: 'Send reminder' })
    ).toBeDisabled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('previews the count and the rendered email without sending', async () => {
    const confirmSpy = vi.spyOn(globalThis, 'confirm');
    mockFetch(previewThenSendHandler);
    render(<AiGiftReminderCommand />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview reminder' }));

    expect(
      await screen.findByText(
        '12 accounts would get the reminder. 2 paying and 1 suppressed left out.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText(PREVIEW.subject)).toBeInTheDocument();
    expect(screen.getByTitle('AI gift reminder preview')).toHaveAttribute(
      'srcdoc',
      PREVIEW.html
    );
    expect(screen.getByTitle('AI gift reminder preview')).toHaveAttribute(
      'sandbox',
      ''
    );
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/ops/send-ai-gift-reminder?dryRun=true',
      expect.objectContaining({ method: 'POST' })
    );
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  test('sends only after the confirm step, then locks again', async () => {
    const confirmSpy = vi
      .spyOn(globalThis, 'confirm')
      .mockImplementation(() => true);
    mockFetch(previewThenSendHandler);
    render(<AiGiftReminderCommand />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview reminder' }));
    await screen.findByText(
      '12 accounts would get the reminder. 2 paying and 1 suppressed left out.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send reminder' }));

    expect(confirmSpy).toHaveBeenCalledWith(
      'Send the AI gift reminder to 12 accounts? Each account gets it once.'
    );
    expect(
      await screen.findByText(
        'Reminder sent to 12 accounts. 0 refused by the provider, 0 unconfirmed and kept as sent, 1 suppressed.'
      )
    ).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      '/api/ops/send-ai-gift-reminder?dryRun=false',
      expect.objectContaining({ method: 'POST' })
    );
    expect(
      screen.getByRole('button', { name: 'Send reminder' })
    ).toBeDisabled();
  });

  test('sends nothing when the confirm step is dismissed', async () => {
    vi.spyOn(globalThis, 'confirm').mockImplementation(() => false);
    mockFetch(previewThenSendHandler);
    render(<AiGiftReminderCommand />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview reminder' }));
    await screen.findByText(
      '12 accounts would get the reminder. 2 paying and 1 suppressed left out.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send reminder' }));

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  test('keeps the send locked when the preview says the gift has ended', async () => {
    mockFetch(() => ({
      ...RESULT,
      count: 0,
      suppressed: 0,
      dryRun: true,
      refused: 'gift_ended',
    }));
    render(<AiGiftReminderCommand />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview reminder' }));

    expect(
      await screen.findByText(
        '0 accounts would get the reminder. 2 paying and 0 suppressed left out. The gift has ended, so nothing can be sent.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Send reminder' })
    ).toBeDisabled();
  });

  test('says how many were not attempted when the send stopped after three failures', async () => {
    vi.spyOn(globalThis, 'confirm').mockImplementation(() => true);
    mockFetch((url) =>
      url.includes('dryRun=true')
        ? { ...RESULT, dryRun: true }
        : {
            ...RESULT,
            dryRun: false,
            count: 4,
            failed: 2,
            unconfirmed: 1,
            notAttempted: 5,
          }
    );
    render(<AiGiftReminderCommand />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview reminder' }));
    await screen.findByText(
      '12 accounts would get the reminder. 2 paying and 1 suppressed left out.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send reminder' }));

    expect(
      await screen.findByText(
        'Reminder sent to 4 accounts. 2 refused by the provider, 1 unconfirmed and kept as sent, 1 suppressed. Stopped after 3 failures in a row: 5 accounts not attempted.'
      )
    ).toBeInTheDocument();
  });

  test('shows the server message when the job fails', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      json: async () => ({
        message: 'Could not run the AI gift reminder job.',
      }),
    });
    render(<AiGiftReminderCommand />);

    fireEvent.click(screen.getByRole('button', { name: 'Preview reminder' }));

    expect(
      await screen.findByText('Could not run the AI gift reminder job.')
    ).toBeInTheDocument();
  });
});
