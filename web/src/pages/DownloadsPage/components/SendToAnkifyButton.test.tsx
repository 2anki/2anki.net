import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import SendToAnkifyButton from './SendToAnkifyButton';

const navigateMock = vi.fn();
const dispatchMock = vi.fn();
const listClientsMock = vi.fn();
const trackMock = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock('../../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    dispatchUploadToAnkify: (...args: unknown[]) => dispatchMock(...args),
    listAnkifyClients: () => listClientsMock(),
  }),
}));

let mockLocalsData:
  | { locals: { patreon: boolean }; autoSyncActive: boolean }
  | undefined;

vi.mock('../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({ data: mockLocalsData }),
}));

const renderButton = (rowName?: ReactNode) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        {rowName}
        <SendToAnkifyButton uploadId={42} describedBy="synthetic-row-name" />
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('SendToAnkifyButton', () => {
  beforeEach(() => {
    navigateMock.mockReset();
    dispatchMock.mockReset();
    listClientsMock.mockReset();
    trackMock.mockReset();
    listClientsMock.mockResolvedValue([{ status: 'active' }]);
    dispatchMock.mockResolvedValue({
      created: 1,
      updated: 0,
      anki_web_sync: 'synced',
    });
  });

  afterEach(() => {
    mockLocalsData = undefined;
  });

  it('renders nothing for non-Ankify users', () => {
    mockLocalsData = { locals: { patreon: false }, autoSyncActive: false };
    const { container } = renderButton();
    expect(container.firstChild).toBeNull();
    expect(listClientsMock).not.toHaveBeenCalled();
  });

  it('keeps the deck name out of the tooltip and describes the button with the row name', async () => {
    mockLocalsData = { locals: { patreon: true }, autoSyncActive: false };
    renderButton(<span id="synthetic-row-name">Synthetic deck.apkg</span>);
    const button = await screen.findByRole('button', {
      name: /send to anki/i,
      description: 'Synthetic deck.apkg',
    });
    await waitFor(() =>
      expect(button).toHaveAttribute(
        'title',
        "You're sending this deck to your hosted Anki and AnkiWeb. Takes a moment."
      )
    );
  });

  it('dispatches the upload for lifetime (patreon) users', async () => {
    mockLocalsData = { locals: { patreon: true }, autoSyncActive: false };
    renderButton();
    const button = await screen.findByRole('button', { name: /send to anki/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(dispatchMock).toHaveBeenCalledWith(42));
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('dispatches the upload for Auto Sync subscribers', async () => {
    mockLocalsData = { locals: { patreon: false }, autoSyncActive: true };
    renderButton();
    const button = await screen.findByRole('button', { name: /send to anki/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);
    await waitFor(() => expect(dispatchMock).toHaveBeenCalledWith(42));
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('explains a failed AnkiWeb sync in words, never the code', async () => {
    mockLocalsData = { locals: { patreon: true }, autoSyncActive: false };
    dispatchMock.mockResolvedValue({
      deck_names: ['Pharmacology'],
      created: 1,
      updated: 0,
      errors: [],
      anki_web_sync: 'failed',
      anki_web_sync_error: 'anki_web_sync_failed',
    });
    renderButton();
    const button = await screen.findByRole('button', { name: /send to anki/i });
    await waitFor(() => expect(button).not.toBeDisabled());
    fireEvent.click(button);

    await waitFor(() =>
      expect(button).toHaveAttribute(
        'title',
        "AnkiWeb didn't accept the sync. Open Anki in your browser and sign in to AnkiWeb."
      )
    );
  });
});
