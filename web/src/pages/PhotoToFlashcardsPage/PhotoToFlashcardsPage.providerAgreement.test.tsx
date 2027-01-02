import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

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

const SINGLE_PICK = {
  status: 'needs_choice',
  seen: 'A phone screenshot with one line of Japanese dialogue.',
  extractedText: '今日はいい天気ですね',
  nothingToStudy: false,
  suggestedOptionId: 'sentence',
  options: [
    {
      id: 'sentence',
      title: 'A sentence card',
      description: 'The full line on the front, its meaning on the back.',
      estimatedCards: 1,
      sampleCard: {
        front: '今日はいい天気ですね',
        back: 'Nice weather today.',
      },
      route: 'deck',
    },
  ],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function consentRequired(): Response {
  return jsonResponse(
    {
      code: 'consent_required',
      message:
        "You haven't agreed to send this to the AI provider on your account.",
    },
    409
  );
}

function deckResponse(cardCount: string): Response {
  return new Response('fake-apkg-bytes', {
    status: 200,
    headers: {
      'X-Card-Count': cardCount,
      'Content-Type': 'application/octet-stream',
    },
  });
}

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const response of responses) {
    fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function requestAt(fetchMock: ReturnType<typeof vi.fn>, call: number) {
  const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
  return { url, body: JSON.parse(init.body as string) as unknown };
}

function renderPage() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={['/photo-to-deck']}>
        <PhotoToFlashcardsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function addPhotoAndConvert() {
  const input = document.getElementById('photo-file-input') as HTMLInputElement;
  const file = new File(['x'], 'screenshot.jpg', { type: 'image/jpeg' });
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Get cards' }));
}

const AGREE_HEADING = 'Photo to Deck sends your photos to OpenAI';

describe('PhotoToFlashcardsPage when the person has not agreed to the AI provider on the account', () => {
  beforeEach(() => {
    mockUseUserLocals.mockReturnValue({
      data: {
        locals: { email: 'test@example.com', patreon: true },
        aiProviders: { chosen: 'openai' },
      },
    });
    vi.stubGlobal(
      'URL',
      Object.assign(class extends URL {}, {
        createObjectURL: vi.fn(() => 'blob:fake'),
        revokeObjectURL: vi.fn(),
      })
    );
    HTMLAnchorElement.prototype.click = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('asks the person to agree to the company on the account', async () => {
    stubFetch(consentRequired());
    renderPage();

    addPhotoAndConvert();

    expect(
      await screen.findByRole('heading', { name: AGREE_HEADING })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your photos go to OpenAI to write your cards. They aren't used to train models."
      )
    ).toBeInTheDocument();
  });

  it('records the agreement for that company and sends the photo again', async () => {
    const fetchMock = stubFetch(
      consentRequired(),
      jsonResponse({ ok: true }),
      deckResponse('6')
    );
    renderPage();
    addPhotoAndConvert();
    await screen.findByRole('heading', { name: AGREE_HEADING });

    fireEvent.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await screen.findByText(/6 cards from your photo\. Deck downloaded\./);
    expect(requestAt(fetchMock, 1)).toEqual({
      url: '/api/chat/consent',
      body: { provider: 'openai' },
    });
    expect(requestAt(fetchMock, 2)).toMatchObject({
      url: '/api/image-occlusion/photo-to-deck',
      body: { imageBase64: 'YWJjMTIz', clarify: '1' },
    });
  });

  it('sends nothing more when the person declines', async () => {
    const fetchMock = stubFetch(consentRequired());
    renderPage();
    addPhotoAndConvert();
    await screen.findByRole('heading', { name: AGREE_HEADING });

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: AGREE_HEADING })).toBeNull()
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Get cards' })).toBeEnabled();
  });

  it('builds the chosen cards once the person agrees after picking a choice', async () => {
    const fetchMock = stubFetch(
      jsonResponse(SINGLE_PICK),
      consentRequired(),
      jsonResponse({ ok: true }),
      deckResponse('1')
    );
    renderPage();
    addPhotoAndConvert();
    await screen.findByRole('heading', {
      name: 'Choose what to make from this photo',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Make 1 card' }));
    await screen.findByRole('heading', { name: AGREE_HEADING });

    fireEvent.click(screen.getByRole('button', { name: 'Agree and continue' }));

    await screen.findByText(/1 card from your photo\. Deck downloaded\./);
    expect(requestAt(fetchMock, 3).body).toEqual(requestAt(fetchMock, 1).body);
  });
});
