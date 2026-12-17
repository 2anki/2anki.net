import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';

import ConfirmEmailFollowUpCommand from './ConfirmEmailFollowUpCommand';

const RESULT = {
  count: 4,
  failed: 0,
  suppressed: 1,
  alreadyRunning: false,
};

function mockFetch(handler: (url: string) => unknown, ok = true) {
  globalThis.fetch = vi.fn().mockImplementation(async (url: string) => ({
    ok,
    status: ok ? 200 : 500,
    statusText: ok ? 'OK' : 'Internal Server Error',
    json: async () => handler(url),
  }));
}

const countThenSend = (url: string) => ({
  ...RESULT,
  dryRun: url.includes('dryRun=true'),
});

describe('ConfirmEmailFollowUpCommand', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  test('keeps the send locked until a count finds recipients', () => {
    mockFetch(countThenSend);
    render(<ConfirmEmailFollowUpCommand />);

    expect(
      screen.getByRole('button', { name: 'Send follow-up' })
    ).toBeDisabled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  test('counts recipients without sending', async () => {
    mockFetch(countThenSend);
    render(<ConfirmEmailFollowUpCommand />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Count follow-up recipients' })
    );

    expect(
      await screen.findByText('4 accounts would get the follow-up.')
    ).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/ops/send-confirm-email-follow-ups?dryRun=true',
      { method: 'POST', credentials: 'include' }
    );
    expect(
      screen.getByRole('button', { name: 'Send follow-up' })
    ).toBeEnabled();
  });

  test('keeps the send locked when the count finds nobody', async () => {
    mockFetch((url) => ({ ...countThenSend(url), count: 0 }));
    render(<ConfirmEmailFollowUpCommand />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Count follow-up recipients' })
    );

    expect(
      await screen.findByText('0 accounts would get the follow-up.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Send follow-up' })
    ).toBeDisabled();
  });

  test('asks before sending and sends nothing when cancelled', async () => {
    const confirmSpy = vi.spyOn(globalThis, 'confirm').mockReturnValue(false);
    mockFetch(countThenSend);
    render(<ConfirmEmailFollowUpCommand />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Count follow-up recipients' })
    );
    await screen.findByText('4 accounts would get the follow-up.');

    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));

    expect(confirmSpy).toHaveBeenCalledWith(
      'Send the follow-up with a sign-in link to 4 accounts? Each account gets it once.'
    );
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  test('sends after the ask and reports what went out', async () => {
    vi.spyOn(globalThis, 'confirm').mockReturnValue(true);
    mockFetch(countThenSend);
    render(<ConfirmEmailFollowUpCommand />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Count follow-up recipients' })
    );
    await screen.findByText('4 accounts would get the follow-up.');

    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));

    expect(
      await screen.findByText(
        'Follow-up sent to 4 accounts. 0 failed, 1 suppressed.'
      )
    ).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenLastCalledWith(
      '/api/ops/send-confirm-email-follow-ups?dryRun=false',
      { method: 'POST', credentials: 'include' }
    );
    expect(
      screen.getByRole('button', { name: 'Send follow-up' })
    ).toBeDisabled();
  });

  test('says when another run holds the job', async () => {
    vi.spyOn(globalThis, 'confirm').mockReturnValue(true);
    mockFetch((url) => ({
      ...countThenSend(url),
      alreadyRunning: !url.includes('dryRun=true'),
    }));
    render(<ConfirmEmailFollowUpCommand />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Count follow-up recipients' })
    );
    await screen.findByText('4 accounts would get the follow-up.');

    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));

    expect(
      await screen.findByText(
        'Another run is sending. Nothing was sent from this one.'
      )
    ).toBeInTheDocument();
  });

  test('shows the server message when the job fails', async () => {
    mockFetch(
      () => ({ message: 'Could not run the confirm email follow-up.' }),
      false
    );
    render(<ConfirmEmailFollowUpCommand />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Count follow-up recipients' })
    );

    expect(
      await screen.findByText('Could not run the confirm email follow-up.')
    ).toBeInTheDocument();
  });
});
