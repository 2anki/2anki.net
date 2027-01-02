import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n from '../../lib/i18n';
import { PhotoToFlashcardsPage } from './PhotoToFlashcardsPage';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/image/prepareImageForVision', () => ({
  prepareImageForVision: vi.fn(async () => ({
    base64: 'YWJjMTIz',
    mediaType: 'image/jpeg',
    width: 800,
    height: 600,
  })),
}));

const mockUseUserLocals = vi.fn();
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

const SERVER_ENGLISH =
  "The AI provider you picked isn't available right now. No credits were used. Pick another one on your account page.";

const GERMAN_REFUSAL =
  'Der KI-Anbieter, den du gewählt hast, ist gerade nicht verfügbar. Es wurde kein Guthaben verbraucht. Wähle auf deiner Kontoseite einen anderen.';

function hasRefusalText(_content: string, element: Element | null): boolean {
  return (
    element?.textContent === GERMAN_REFUSAL &&
    Array.from(element.children).every(
      (child) => child.textContent !== GERMAN_REFUSAL
    )
  );
}

function refuseWithProviderUnavailable() {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 'ai_provider_unavailable',
          message: SERVER_ENGLISH,
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    )
  );
}

function refuseWithUnknownCode() {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 'something_new',
          message: 'Raw English server text',
        }),
        { status: 500, headers: { 'Content-Type': 'application/json' } }
      )
    )
  );
}

function convertOnePhoto() {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter>
        <PhotoToFlashcardsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const input = document.getElementById('photo-file-input') as HTMLInputElement;
  const photo = new File(['x'], 'note.jpg', { type: 'image/jpeg' });
  fireEvent.change(input, { target: { files: [photo] } });
  fireEvent.click(screen.getByRole('button', { name: 'Karten erstellen' }));
}

describe('PhotoToFlashcardsPage when the picked AI provider is not offered', () => {
  beforeEach(async () => {
    mockUseUserLocals.mockReturnValue({
      data: { locals: { email: 'test@example.com', subscriptions: [] } },
    });
    await i18n.changeLanguage('de');
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:fake'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await i18n.changeLanguage('en');
  });

  it('shows the refusal in the reader language, not the English server text', async () => {
    refuseWithProviderUnavailable();

    convertOnePhoto();

    expect(await screen.findByText(hasRefusalText)).toBeInTheDocument();
    expect(screen.queryByText(SERVER_ENGLISH)).toBeNull();
  });

  it('links the refusal to the account page in the reader language', async () => {
    refuseWithProviderUnavailable();

    convertOnePhoto();

    await screen.findByText(hasRefusalText);
    expect(screen.getByRole('link', { name: 'Kontoseite' })).toHaveAttribute(
      'href',
      '/account'
    );
  });

  it('shows a localized generic error for an error code the page does not know', async () => {
    refuseWithUnknownCode();

    convertOnePhoto();

    expect(
      await screen.findByText(
        'Bei uns ist etwas schiefgelaufen. Versuch es gleich erneut.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Raw English server text')).toBeNull();
  });
});
