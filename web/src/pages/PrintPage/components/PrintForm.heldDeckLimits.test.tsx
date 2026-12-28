import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import PrintForm from './PrintForm';
import { memoryRecords } from '../../../lib/upload/heldFile';
import { createHeldPrintFileStore } from './heldPrintFile';

const { localsHolder, trackMock } = vi.hoisted(() => ({
  localsHolder: { value: {} as unknown },
  trackMock: vi.fn(),
}));

vi.mock('../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    refetch: vi.fn(),
    ...(localsHolder.value as object),
  }),
}));

vi.mock('../../../lib/analytics/track', () => ({
  track: trackMock,
}));

function previewResponse(): Response {
  const body = {
    image: 'data:image/png;base64,AAA',
    totalCards: 42,
    previewedCards: 3,
  };
  return {
    ok: true,
    status: 200,
    json: async () => body,
    clone() {
      return { json: async () => body };
    },
  } as unknown as Response;
}

function signedIn(
  locals: { patreon: boolean; subscriber: boolean },
  freePrintAvailable: boolean | null
) {
  return {
    data: { user: { id: 7 }, locals, freePrintAvailable },
    isLoading: false,
    isError: false,
  };
}

describe('PrintForm hands back a held deck without changing the print limits', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => previewResponse());
    trackMock.mockClear();
    sessionStorage.clear();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function returnSignedIn(locals: unknown) {
    const records = memoryRecords(true);
    const heldFile = createHeldPrintFileStore(records);
    await heldFile.save([new File(['deck'], 'Biology.apkg')]);
    localsHolder.value = locals;
    render(
      <MemoryRouter>
        <PrintForm heldFile={heldFile} />
      </MemoryRouter>
    );
    expect(await screen.findByText(/first 3 of 42 cards/i)).toBeInTheDocument();
    expect(trackMock).toHaveBeenCalledWith('print_held_deck_returned');
    expect(await records.get()).toBeNull();
  }

  test('a free account with its PDF for the month used previews the deck and is offered a day pass', async () => {
    await returnSignedIn(
      signedIn({ patreon: false, subscriber: false }, false)
    );

    expect(
      await screen.findByRole('button', { name: /Get a day pass/i })
    ).toBeInTheDocument();
  });

  test('a pass holder previews the deck and is not offered another pass', async () => {
    await returnSignedIn(signedIn({ patreon: false, subscriber: true }, false));

    expect(
      screen.queryByRole('button', { name: /Get a day pass/i })
    ).not.toBeInTheDocument();
  });
});
