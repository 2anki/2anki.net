import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { PhotoToFlashcardsPage } from './PhotoToFlashcardsPage';
import { track } from '../../lib/analytics/track';
import i18n from '../../lib/i18n';
import {
  HANDOFF_PHOTOS_STATE_KEY,
  HANDOFF_SKIPPED_STATE_KEY,
} from '../../lib/photos/photosFromUpload';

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

interface SentBody {
  imageBase64: string;
  clarify?: string;
  language?: string;
  choice?: string;
  instruction?: string;
}

const SINGLE_PICK = {
  status: 'needs_choice',
  seen: 'A phone screenshot of a game with one line of Japanese dialogue.',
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
    {
      id: 'vocabulary',
      title: 'Vocabulary cards',
      description: 'One card per word in the line.',
      estimatedCards: 5,
      sampleCard: { front: '天気', back: 'weather' },
      route: 'deck',
    },
    {
      id: 'sentence_and_vocabulary',
      title: 'Sentence and vocabulary',
      description: 'The sentence card plus one card per word.',
      estimatedCards: 6,
      sampleCard: {
        front: '今日はいい天気ですね',
        back: 'Nice weather today.',
      },
      route: 'deck',
    },
  ],
};

const SEVERAL_PARTS = {
  status: 'needs_choice',
  seen: 'A textbook page with a terms table, two paragraphs and a labelled diagram.',
  extractedText: 'Mitochondria: the powerhouse of the cell',
  nothingToStudy: false,
  suggestedOptionId: 'terms',
  options: [
    {
      id: 'terms',
      title: 'The terms table',
      description: 'One card per term.',
      estimatedCards: 8,
      sampleCard: { front: 'Mitochondria', back: 'Makes ATP' },
      route: 'deck',
    },
    {
      id: 'key_facts',
      title: 'Facts from the paragraphs',
      description: 'Questions on the main points.',
      estimatedCards: 4,
      sampleCard: { front: 'What does ATP store?', back: 'Energy' },
      route: 'deck',
    },
    {
      id: 'diagram',
      title: 'The labelled diagram',
      description: 'Hide each label and recall it.',
      estimatedCards: 5,
      route: 'image-occlusion',
    },
  ],
};

const NOTHING_TO_STUDY = {
  status: 'needs_choice',
  seen: 'A photo of a cat asleep on a sofa.',
  extractedText: '',
  nothingToStudy: true,
  options: [],
};

function LocationProbe() {
  const location = useLocation();
  return (
    <span data-testid="location">{location.pathname + location.search}</span>
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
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

function sentBody(fetchMock: ReturnType<typeof vi.fn>, call: number) {
  const [, init] = fetchMock.mock.calls[call] as [string, RequestInit];
  return JSON.parse(init.body as string) as SentBody;
}

function creditsExhaustedResponse(): Response {
  return jsonResponse(
    {
      code: 'ai_credits_exhausted',
      message:
        "You're out of AI credits. They come back when your allowance resets.",
    },
    402
  );
}

function stubFetch(...responses: Response[]) {
  const fetchMock = vi.fn();
  for (const response of responses) {
    fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderPage(
  routerState?: Record<string, unknown>,
  search = '',
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter
        initialEntries={[
          { pathname: '/photo-to-deck', search, state: routerState },
        ]}
      >
        <PhotoToFlashcardsPage />
        <LocationProbe />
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

async function openChoiceView() {
  addPhotoAndConvert();
  return screen.findByRole('heading', {
    name: 'Choose what to make from this photo',
  });
}

describe('PhotoToFlashcardsPage choices', () => {
  beforeEach(() => {
    mockUseUserLocals.mockReturnValue({
      data: { locals: { email: 'test@example.com', patreon: true } },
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

  it('asks the server for choices on every photo request', async () => {
    const fetchMock = stubFetch(deckResponse('7'));
    renderPage();
    addPhotoAndConvert();

    await screen.findByText(/7 cards from your photo\. Deck downloaded\./);
    expect(sentBody(fetchMock, 0)).toMatchObject({
      clarify: '1',
      language: 'en',
      imageBase64: 'YWJjMTIz',
    });
    expect(sentBody(fetchMock, 0).choice).toBeUndefined();
    expect(
      screen.queryByRole('heading', {
        name: 'Choose what to make from this photo',
      })
    ).toBeNull();
  });

  it('sends the interface language on the request for choices and on the build', async () => {
    await i18n.changeLanguage('de');
    try {
      const fetchMock = stubFetch(jsonResponse(SINGLE_PICK), deckResponse('5'));
      renderPage();
      const input = document.getElementById(
        'photo-file-input'
      ) as HTMLInputElement;
      fireEvent.change(input, {
        target: {
          files: [new File(['x'], 'screenshot.jpg', { type: 'image/jpeg' })],
        },
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n.t('photo.getCards', { ns: 'tools' }),
        })
      );
      fireEvent.click(
        await screen.findByRole('button', {
          name: i18n.t('photo.choice.make', { ns: 'tools', count: 1 }),
        })
      );
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

      expect(sentBody(fetchMock, 0).language).toBe('de');
      expect(sentBody(fetchMock, 1).language).toBe('de');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('asks for choices on photos handed over from the upload page', async () => {
    const fetchMock = stubFetch(jsonResponse(SINGLE_PICK));
    renderPage({
      [HANDOFF_PHOTOS_STATE_KEY]: [
        new File(['x'], 'page-1.jpg', { type: 'image/jpeg' }),
      ],
      [HANDOFF_SKIPPED_STATE_KEY]: 2,
    });

    expect(
      screen.getByText(
        'Loaded 1 photos from your upload. Not loaded: 2. Add them once these cards are made.'
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Get cards' }));

    expect(
      await screen.findByRole('heading', {
        name: 'Choose what to make from this photo',
      })
    ).toBeInTheDocument();
    expect(sentBody(fetchMock, 0)).toMatchObject({ clarify: '1' });
  });

  it.each([
    [
      'a free user',
      { email: 'test@example.com', patreon: false },
      "You're out of AI credits. A one-time top-up, no subscription, adds enough for several more decks and stays good for 90 days. Or wait for your free reset.",
    ],
    [
      'a paying user',
      { email: 'test@example.com', patreon: true },
      "You're out of AI credits. A one-time top-up adds enough for several more decks and stays good for 90 days. Or wait for your plan's credits to reset.",
    ],
    [
      'a pass holder',
      { email: 'test@example.com', passKind: '7d' },
      "Your pass's AI credits are used up. A one-time top-up adds enough for several more decks.",
    ],
  ])(
    'tells %s what to do when AI credits run out on the read',
    async (_label, locals, message) => {
      mockUseUserLocals.mockReturnValue({ data: { locals } });
      stubFetch(creditsExhaustedResponse());
      renderPage();

      addPhotoAndConvert();

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Buy 250 credits for $5' })
      ).toBeInTheDocument();
    }
  );

  it('confirms the credits a buyer returns with, refreshes the balance and cleans the address', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      stubFetch();
      renderPage(undefined, '?credits=added&session_id=cs_test_1', queryClient);

      expect(
        await screen.findByText(
          '250 credits added. Valid through March 10, 2027.'
        )
      ).toBeInTheDocument();
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['aiCredits'] });
      await waitFor(() =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          /^\/photo-to-deck$/
        )
      );
      expect(
        screen.getByRole('button', { name: 'Get cards' })
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a signed-out visitor with the credits parameter as /upload does and calls no API', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    try {
      mockUseUserLocals.mockReturnValue({ data: undefined });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
      const fetchMock = stubFetch();
      renderPage(undefined, '?credits=added&session_id=cs_test_1', queryClient);

      expect(
        await screen.findByText(
          '250 credits added. Valid through March 10, 2027.'
        )
      ).toBeInTheDocument();
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['aiCredits'] });
      await waitFor(() =>
        expect(screen.getByTestId('location')).toHaveTextContent(
          /^\/photo-to-deck$/
        )
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows no credits confirmation on an ordinary visit', () => {
    stubFetch();
    renderPage(undefined, '?source=nav');

    expect(screen.queryByText(/credits added/)).toBeNull();
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/photo-to-deck?source=nav'
    );
  });

  it('starts the credit pack checkout from the photo page when credits run out', async () => {
    const fetchMock = stubFetch(
      creditsExhaustedResponse(),
      jsonResponse({}, 503)
    );
    renderPage();
    addPhotoAndConvert();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Buy 250 credits for $5' })
    );

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toMatch(/checkout\/credit-pack$/);
    expect(JSON.parse(init.body as string)).toMatchObject({
      source: 'credits_photo',
    });
  });

  it('offers to buy credits in the choice view when credits run out on the build', async () => {
    const fetchMock = stubFetch(
      jsonResponse(SINGLE_PICK),
      creditsExhaustedResponse(),
      jsonResponse({}, 503)
    );
    mockUseUserLocals.mockReturnValue({
      data: { locals: { email: 'test@example.com', patreon: false } },
    });
    renderPage();
    await openChoiceView();

    fireEvent.click(screen.getByRole('button', { name: 'Make 1 card' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "You're out of AI credits. A one-time top-up, no subscription, adds enough for several more decks and stays good for 90 days. Or wait for your free reset."
    );
    expect(
      screen.getByRole('heading', {
        name: 'Choose what to make from this photo',
      })
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Buy 250 credits for $5' })
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const [, init] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      source: 'credits_photo',
    });
  });

  it('shows the throwaway-address refusal in the choice view when the build after a pick is refused', async () => {
    const fetchMock = stubFetch(
      jsonResponse(SINGLE_PICK),
      jsonResponse(
        {
          message:
            "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans.",
          code: 'disposable_email',
          used: 0,
          limit: 0,
        },
        429
      )
    );
    mockUseUserLocals.mockReturnValue({
      data: {
        locals: { email: 'test@example.com', patreon: false },
        user: { disposable_email: true },
      },
    });
    renderPage();
    await openChoiceView();

    fireEvent.click(screen.getByRole('button', { name: 'Make 1 card' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans."
    );
    expect(
      screen.getByRole('heading', {
        name: 'Choose what to make from this photo',
      })
    ).toBeInTheDocument();
    expect(sentBody(fetchMock, 1)).toMatchObject({ choice: 'sentence' });
    expect(vi.mocked(track)).not.toHaveBeenCalledWith(
      'photo_quota_reached',
      expect.anything()
    );
  });

  it('links the AI provider refusal to the account page in the choice view when the build after a pick is refused', async () => {
    stubFetch(
      jsonResponse(SINGLE_PICK),
      jsonResponse(
        {
          code: 'ai_provider_unavailable',
          message: 'Raw English server text',
        },
        409
      )
    );
    renderPage();
    await openChoiceView();

    fireEvent.click(screen.getByRole('button', { name: 'Make 1 card' }));

    expect(
      await screen.findByRole('link', { name: 'account page' })
    ).toHaveAttribute('href', '/account');
    expect(
      screen.getByRole('heading', {
        name: 'Choose what to make from this photo',
      })
    ).toBeInTheDocument();
    expect(screen.queryByText('Raw English server text')).toBeNull();
  });

  it('says in the interface language that AI credits ran out on the read', async () => {
    await i18n.changeLanguage('de');
    try {
      mockUseUserLocals.mockReturnValue({
        data: { locals: { email: 'test@example.com', patreon: false } },
      });
      stubFetch(creditsExhaustedResponse());
      renderPage();
      const input = document.getElementById(
        'photo-file-input'
      ) as HTMLInputElement;
      fireEvent.change(input, {
        target: {
          files: [new File(['x'], 'screenshot.jpg', { type: 'image/jpeg' })],
        },
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n.t('photo.getCards', { ns: 'tools' }),
        })
      );

      expect(
        await screen.findByText(i18n.t('aiCreditsExhausted', { ns: 'chat' }))
      ).toBeInTheDocument();
      expect(screen.queryByText(/You're out of AI credits/)).toBeNull();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  describe('single pick', () => {
    it('shows what was seen, the text found and the suggested option', async () => {
      stubFetch(jsonResponse(SINGLE_PICK));
      renderPage();
      const heading = await openChoiceView();

      await waitFor(() => expect(heading).toHaveFocus());
      expect(screen.getByText(SINGLE_PICK.seen)).toBeInTheDocument();
      expect(screen.getByText('Text found')).toBeInTheDocument();
      expect(
        screen.getByRole('radio', { name: /A sentence card/ })
      ).toBeChecked();
      expect(
        screen.getByRole('radio', { name: /A sentence card/ })
      ).toHaveAccessibleName('A sentence card Suggested');
      expect(
        screen.getByRole('radio', { name: 'Something else' })
      ).not.toBeChecked();
      expect(screen.getByText('Nice weather today.')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Make 1 card' })
      ).toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('updates the sample card and the count when another option is picked', async () => {
      stubFetch(jsonResponse(SINGLE_PICK));
      renderPage();
      await openChoiceView();

      fireEvent.click(screen.getByRole('radio', { name: 'Vocabulary cards' }));

      expect(screen.getByText('weather')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Make 5 cards' })
      ).toBeInTheDocument();
    });

    it('builds the picked option from the same image and shows the deck', async () => {
      const fetchMock = stubFetch(jsonResponse(SINGLE_PICK), deckResponse('5'));
      renderPage();
      await openChoiceView();

      fireEvent.click(screen.getByRole('radio', { name: 'Vocabulary cards' }));
      fireEvent.click(screen.getByRole('button', { name: 'Make 5 cards' }));

      await screen.findByText(/5 cards from your photo\. Deck downloaded\./);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(sentBody(fetchMock, 1)).toMatchObject({
        imageBase64: 'YWJjMTIz',
        choice: 'vocabulary',
        clarify: '1',
        language: 'en',
      });
      expect(sentBody(fetchMock, 1).instruction).toBeUndefined();
      expect(
        screen.queryByRole('heading', {
          name: 'Choose what to make from this photo',
        })
      ).toBeNull();
    });

    it('sends the free text as an instruction for Something else', async () => {
      const fetchMock = stubFetch(jsonResponse(SINGLE_PICK), deckResponse('3'));
      renderPage();
      await openChoiceView();

      fireEvent.click(screen.getByRole('radio', { name: 'Something else' }));
      const box = screen.getByRole('textbox', {
        name: 'Describe the cards you want',
      });
      expect(box).toHaveAttribute('maxLength', '500');
      expect(screen.getByRole('button', { name: 'Make cards' })).toBeDisabled();

      fireEvent.change(box, {
        target: { value: 'Kanji readings with furigana' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Make cards' }));

      await screen.findByText(/3 cards from your photo\. Deck downloaded\./);
      const body = sentBody(fetchMock, 1);
      expect(body.instruction).toBe('Kanji readings with furigana');
      expect(body.choice).toBeUndefined();
    });

    it('keeps the choices on screen when the build fails', async () => {
      stubFetch(
        jsonResponse(SINGLE_PICK),
        jsonResponse({ message: 'Something broke on our end.' }, 500)
      );
      renderPage();
      await openChoiceView();

      fireEvent.click(screen.getByRole('button', { name: 'Make 1 card' }));

      expect(
        await screen.findByText(
          'Something broke on our end. Try again in a moment.'
        )
      ).toBeInTheDocument();
      expect(
        screen.getByRole('radio', { name: /A sentence card/ })
      ).toBeChecked();
      expect(
        screen.getByRole('button', { name: 'Make 1 card' })
      ).not.toBeDisabled();
    });

    it('shows the building state while the deck is made', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse(SINGLE_PICK))
        .mockReturnValueOnce(new Promise<Response>(() => undefined));
      vi.stubGlobal('fetch', fetchMock);
      renderPage();
      await openChoiceView();

      fireEvent.click(screen.getByRole('button', { name: 'Make 1 card' }));

      expect(
        await screen.findByRole('button', { name: 'Making your cards' })
      ).toBeDisabled();
    });

    it('goes back to the form without building anything', async () => {
      const fetchMock = stubFetch(jsonResponse(SINGLE_PICK));
      renderPage();
      await openChoiceView();

      fireEvent.click(screen.getByRole('button', { name: 'Back' }));

      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Get cards' })).toHaveFocus()
      );
      expect(screen.queryByRole('radio', { name: /A sentence card/ })).toBe(
        null
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('several parts', () => {
    it('offers one checkbox per part with its count and sums the button', async () => {
      stubFetch(jsonResponse(SEVERAL_PARTS));
      renderPage();
      await openChoiceView();

      expect(
        screen.getByRole('checkbox', { name: /The terms table/ })
      ).toBeChecked();
      expect(
        screen.getByRole('checkbox', { name: /Facts from the paragraphs/ })
      ).toBeChecked();
      expect(screen.getByText('8 cards')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Make 12 cards' })
      ).toBeInTheDocument();
      expect(screen.queryByRole('radio', { name: /terms/ })).toBeNull();

      fireEvent.click(
        screen.getByRole('checkbox', { name: /Facts from the paragraphs/ })
      );
      expect(
        screen.getByRole('button', { name: 'Make 8 cards' })
      ).toBeInTheDocument();
    });

    it('links the diagram to Image occlusion instead of building it', async () => {
      stubFetch(jsonResponse(SEVERAL_PARTS));
      renderPage();
      await openChoiceView();

      expect(
        screen.queryByRole('checkbox', { name: /The labelled diagram/ })
      ).toBeNull();
      expect(screen.getByText('The labelled diagram')).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Open Image occlusion' })
      ).toHaveAttribute('href', '/image-occlusion');
    });

    it('posts the checked parts as a comma-separated choice', async () => {
      const fetchMock = stubFetch(
        jsonResponse(SEVERAL_PARTS),
        deckResponse('12')
      );
      renderPage();
      await openChoiceView();

      fireEvent.click(screen.getByRole('button', { name: 'Make 12 cards' }));

      await screen.findByText(/12 cards from your photo\. Deck downloaded\./);
      expect(sentBody(fetchMock, 1).choice).toBe('terms,key_facts');
    });

    it('disables the build button when no part is checked', async () => {
      stubFetch(jsonResponse(SEVERAL_PARTS));
      renderPage();
      await openChoiceView();

      fireEvent.click(
        screen.getByRole('checkbox', { name: /The terms table/ })
      );
      fireEvent.click(
        screen.getByRole('checkbox', { name: /Facts from the paragraphs/ })
      );

      expect(screen.getByRole('button', { name: 'Make cards' })).toBeDisabled();
    });
  });

  describe('nothing to study', () => {
    async function openNothingView() {
      addPhotoAndConvert();
      return screen.findByRole('heading', {
        name: 'Nothing to study in this photo',
      });
    }

    it('says what was seen and offers retake, another image and a note', async () => {
      stubFetch(jsonResponse(NOTHING_TO_STUDY));
      renderPage();
      const heading = await openNothingView();

      await waitFor(() => expect(heading).toHaveFocus());
      expect(screen.getByText(NOTHING_TO_STUDY.seen)).toBeInTheDocument();
      expect(
        screen.getByText('Retake photo', { selector: 'button' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Choose a different image' })
      ).toBeInTheDocument();
      expect(
        screen.getByRole('textbox', { name: 'Tell us what you expected' })
      ).toHaveAttribute('maxLength', '500');
      expect(screen.queryByText('Text found')).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();
    });

    it('retries the same image with the note as the instruction', async () => {
      const fetchMock = stubFetch(
        jsonResponse(NOTHING_TO_STUDY),
        deckResponse('2')
      );
      renderPage();
      await openNothingView();

      fireEvent.change(
        screen.getByRole('textbox', { name: 'Tell us what you expected' }),
        { target: { value: 'The breed name on the collar tag' } }
      );
      fireEvent.click(
        screen.getByRole('button', { name: 'Try again with this note' })
      );

      await screen.findByText(/2 cards from your photo\. Deck downloaded\./);
      expect(sentBody(fetchMock, 1)).toMatchObject({
        imageBase64: 'YWJjMTIz',
        instruction: 'The breed name on the collar tag',
      });
      expect(sentBody(fetchMock, 1).choice).toBeUndefined();
    });

    it('drops the photo and opens the camera to retake it', async () => {
      stubFetch(jsonResponse(NOTHING_TO_STUDY));
      renderPage();
      await openNothingView();
      const camera = document.getElementById(
        'photo-camera-input'
      ) as HTMLInputElement;
      const cameraClick = vi.spyOn(camera, 'click');

      fireEvent.click(screen.getByText('Retake photo', { selector: 'button' }));

      expect(cameraClick).toHaveBeenCalled();
      expect(
        screen.queryByRole('button', { name: 'Remove photo 1' })
      ).toBeNull();
    });

    it('drops the photo and opens the picker for a different image', async () => {
      stubFetch(jsonResponse(NOTHING_TO_STUDY));
      renderPage();
      await openNothingView();
      const input = document.getElementById(
        'photo-file-input'
      ) as HTMLInputElement;
      const pickerClick = vi.spyOn(input, 'click');

      fireEvent.click(
        screen.getByRole('button', { name: 'Choose a different image' })
      );

      expect(pickerClick).toHaveBeenCalled();
      expect(
        screen.queryByRole('button', { name: 'Remove photo 1' })
      ).toBeNull();
      expect(
        screen.queryByRole('heading', {
          name: 'Nothing to study in this photo',
        })
      ).toBeNull();
    });
  });

  it('continues with the next photo once the choice is built', async () => {
    const fetchMock = stubFetch(
      jsonResponse(SINGLE_PICK),
      deckResponse('3'),
      deckResponse('4')
    );
    renderPage();
    const input = document.getElementById(
      'photo-file-input'
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          new File(['x'], 'one.jpg', { type: 'image/jpeg' }),
          new File(['y'], 'two.jpg', { type: 'image/jpeg' }),
        ],
      },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Get cards from 2 photos' })
    );
    await screen.findByRole('heading', {
      name: 'Choose what to make from this photo',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Make 1 card' }));

    await screen.findByText(/7 cards from 2 photos\. Decks downloaded\./);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sentBody(fetchMock, 2).choice).toBeUndefined();
  });

  it('renders model-written text as text, not markup', async () => {
    stubFetch(
      jsonResponse({
        ...SINGLE_PICK,
        seen: '<img src=x onerror="alert(1)">A screenshot',
      })
    );
    renderPage();
    await openChoiceView();

    expect(
      screen.getByText('<img src=x onerror="alert(1)">A screenshot')
    ).toBeInTheDocument();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('suppresses what the photo shows and keeps its filename out of alt text', async () => {
    stubFetch(jsonResponse(SINGLE_PICK));
    renderPage();
    await openChoiceView();

    expect(
      screen.getByText(SINGLE_PICK.seen).closest('[data-hj-suppress]')
    ).not.toBeNull();
    expect(
      screen
        .getByRole('region', { name: 'Text found' })
        .closest('[data-hj-suppress]')
    ).not.toBeNull();
    expect(
      screen.getByText('A sentence card').closest('[data-hj-suppress]')
    ).not.toBeNull();
    expect(document.querySelector('[alt*="screenshot"]')).toBeNull();
    expect(
      screen
        .getByRole('img', { name: 'Your photo' })
        .closest('[data-hj-suppress]')
    ).not.toBeNull();
  });
});
