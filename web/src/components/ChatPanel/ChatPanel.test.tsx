import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatPanel, { consumeSseEvents } from './ChatPanel';

window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

import { useUserLocals } from '../../lib/hooks/useUserLocals';

type UserLocalsReturn = ReturnType<typeof useUserLocals>;

const mockUseUserLocals = vi.mocked(useUserLocals);

const makeLocals = (
  chat_consent_at: string | null,
  subscriber = true
): UserLocalsReturn => ({
  data: {
    locals: {
      owner: 1,
      patreon: false,
      subscriber,
      subscriptionInfo: { active: subscriber, email: '', linked_email: '' },
    },
    linked_email: '',
    user: {
      id: 1 as import('@server/data_layer/public/Users').UsersId,
      name: 'Test User',
      email: 'test@example.com',
      created_at: null,
      patreon: false,
      chat_consent_at,
    },
  },
  isLoading: false,
  error: null,
  isError: false,
  refetch: vi.fn(),
});

const consentedLocals = makeLocals('2026-01-01T00:00:00.000Z');
const unconsentedLocals = makeLocals(null);
const freeUserLocals = makeLocals('2026-01-01T00:00:00.000Z', false);

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
  postMultipart: vi.fn(),
  get: vi.fn().mockResolvedValue({}),
  patch: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
}));

import { get, patch, post, postMultipart, put } from '../../lib/backend/api';
import { track } from '../../lib/analytics/track';

const mockTrack = track as ReturnType<typeof vi.fn>;

const mockPost = post as ReturnType<typeof vi.fn>;
const mockGet = get as ReturnType<typeof vi.fn>;
const mockPatch = patch as ReturnType<typeof vi.fn>;
const mockPostMultipart = postMultipart as ReturnType<typeof vi.fn>;

beforeEach(() => {
  mockUseUserLocals.mockReturnValue(consentedLocals);
});

function makeSseResponse(events: Array<{ event: string; data: unknown }>) {
  const encoder = new TextEncoder();
  const chunks = events.map(({ event, data }) =>
    encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  );
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return { ok: true, status: 200, body: stream };
}

function renderChatPanel(props: React.ComponentProps<typeof ChatPanel> = {}) {
  return render(
    <MemoryRouter>
      <ChatPanel {...props} />
    </MemoryRouter>
  );
}

describe('ChatPanel — empty state', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('renders heading "What are you studying?" when no messages', () => {
    renderChatPanel();
    expect(
      screen.getByRole('heading', { name: 'What are you studying?' })
    ).toBeInTheDocument();
  });

  it('renders the composer pill in the empty state', () => {
    renderChatPanel();
    expect(
      screen.getByRole('textbox', { name: 'Message input' })
    ).toBeInTheDocument();
  });

  it('does not render starter chip buttons', () => {
    renderChatPanel();
    expect(
      screen.queryByRole('button', { name: 'Make cards from a topic' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Explain this concept' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Quiz me' })
    ).not.toBeInTheDocument();
  });

  it('does not render a descriptive sub-line below the heading', () => {
    renderChatPanel();
    expect(
      screen.queryByText(
        'Ask a question, paste your notes, or attach a PDF — get flashcards back.'
      )
    ).not.toBeInTheDocument();
  });
});

describe('ChatPanel — send button state', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('send button is disabled when input is empty', () => {
    renderChatPanel();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });

  it('send button is enabled when input has content', () => {
    renderChatPanel();
    const textarea = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    expect(
      screen.getByRole('button', { name: 'Send message' })
    ).not.toBeDisabled();
  });
});

describe('ChatPanel — user message layout', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('renders user message with aria-label "User message"', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Answer', conversationId: 1 } },
      ])
    );
    renderChatPanel();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'My question' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => {
      expect(screen.getByLabelText('User message')).toBeInTheDocument();
    });
  });
});

describe('ChatPanel — long user message collapse', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('shows "Show full message" toggle for long messages', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Short reply', conversationId: 1 } },
      ])
    );
    const longMessage = 'A'.repeat(700);
    renderChatPanel({
      initialMessages: [{ role: 'user', content: longMessage }],
    });
    expect(
      screen.getByRole('button', { name: 'Show full message' })
    ).toBeInTheDocument();
  });

  it('toggles to "Show less" after clicking "Show full message"', () => {
    const longMessage = 'B'.repeat(700);
    renderChatPanel({
      initialMessages: [{ role: 'user', content: longMessage }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Show full message' }));
    expect(
      screen.getByRole('button', { name: 'Show less' })
    ).toBeInTheDocument();
  });
});

describe('ChatPanel — assistant message layout', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('renders assistant prose without a user-message aria-label', async () => {
    renderChatPanel({
      initialMessages: [{ role: 'assistant', content: 'The answer is 42.' }],
    });
    expect(screen.getByText('The answer is 42.')).toBeInTheDocument();
    expect(screen.queryByLabelText('User message')).not.toBeInTheDocument();
  });
});

describe('ChatPanel — CardPreview integration', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:test'),
      revokeObjectURL: vi.fn(),
    });
  });

  it('renders "Download deck" button when message has cards', () => {
    renderChatPanel({
      initialMessages: [
        {
          role: 'assistant',
          content: '',
          cards: [{ front: 'Q1', back: 'A1' }],
        },
      ],
    });
    expect(
      screen.getByRole('button', { name: 'Download deck' })
    ).toBeInTheDocument();
  });

  it('"Download deck" button calls the deck API', async () => {
    mockPost.mockResolvedValueOnce({
      ok: true,
      blob: () => Promise.resolve(new Blob()),
    });
    renderChatPanel({
      initialMessages: [
        {
          role: 'assistant',
          content: '',
          cards: [{ front: 'Q1', back: 'A1' }],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/deck',
        expect.objectContaining({ cards: [{ front: 'Q1', back: 'A1' }] })
      );
    });
  });
});

describe('ChatPanel — per-turn deck download and naming', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    mockPatch.mockResolvedValue({ ok: true, status: 204 });
    Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:test'),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function saveDeckWith(response: unknown) {
    mockPost.mockResolvedValueOnce(response);
    renderChatPanel({
      initialMessages: [
        {
          role: 'assistant',
          content: '',
          cards: [{ front: 'Q1', back: 'A1' }],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  }

  it('says how many cards were made and when the limit resets when the month is used up', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    saveDeckWith({
      ok: false,
      status: 402,
      json: () =>
        Promise.resolve({
          code: 'monthly_limit',
          cards_used: 95,
          limit: 100,
          reset_on: '2026-12-01T00:00:00.000Z',
        }),
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "This deck would go past your 100 free cards this month. You've made 95 of 100. The limit resets on 1 December 2026. A plan lets you convert more now."
    );
  });

  it('names the per-deck cap, not the month, when that refused a throwaway-email deck', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    saveDeckWith({
      ok: false,
      status: 402,
      json: () =>
        Promise.resolve({
          code: 'monthly_limit',
          cards_used: 30,
          limit: 100,
          reset_on: '2026-12-01T00:00:00.000Z',
          deck_cap: 21,
        }),
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That is more cards than a throwaway email address can convert at once. On a throwaway email address, you can convert up to 21 cards at once. Change your email address to convert more. A plan lets you convert more now.'
    );
  });

  it('keeps the generic deck error when a refusal carries no usage', async () => {
    saveDeckWith({
      ok: false,
      status: 402,
      json: () => Promise.resolve({ code: 'monthly_limit' }),
    });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't generate the deck. Try again.");
    expect(alert.textContent).not.toMatch(/undefined|NaN/);
  });

  it('downloads an MCQ turn as mcq even when the selector defaults to Basic', async () => {
    mockPost.mockResolvedValueOnce({
      ok: true,
      blob: () => Promise.resolve(new Blob()),
    });
    renderChatPanel({
      initialMessages: [
        {
          role: 'assistant',
          content: '',
          cards: [
            {
              front: 'Which enzyme hydrolyses starch?',
              back: '',
              options: ['Lipase', 'Amylase', 'Protease', 'Lactase'],
              correctIndex: 1,
            },
          ],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/deck',
        expect.objectContaining({ templateSlug: 'mcq' })
      );
    });
  });

  it('prefills the deck name from a Deck: line in the assistant message', () => {
    renderChatPanel({
      initialMessages: [
        {
          role: 'assistant',
          content: '',
          contentBefore: 'Deck: Japanese — Time Words',
          cards: [{ front: 'Q1', back: 'A1' }],
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
    const input = screen.getByRole('textbox', {
      name: 'Deck name',
    }) as HTMLInputElement;
    expect(input.value).toBe('Japanese — Time Words');
  });

  it('falls back to the conversation title when there is no Deck line', () => {
    renderChatPanel({
      initialMessages: [
        {
          role: 'assistant',
          content: '',
          contentBefore: 'Here are your cards.',
          cards: [{ front: 'Q1', back: 'A1' }],
        },
      ],
      initialTitle: 'Cell Biology chat',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
    const input = screen.getByRole('textbox', {
      name: 'Deck name',
    }) as HTMLInputElement;
    expect(input.value).toBe('Cell Biology chat');
  });
});

describe('ChatPanel — reselecting the current note type', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    mockPatch.mockResolvedValue({ ok: true, status: 204 });
  });

  it('regenerates when the reselected note type does not match the current cards', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: 'Reply',
            conversationId: 7,
            cards: [{ front: 'The capital is {{c1::Oslo}}', back: '' }],
          },
        },
      ])
    );
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'furigana deck' },
        {
          role: 'assistant',
          content: 'Reply',
          cards: [{ front: 'Capital?', back: 'Oslo' }],
        },
      ],
      initialTemplateSlug: 'cloze',
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/conversations/7/regenerate',
        { templateSlug: 'cloze' }
      );
    });
  });

  it('does not regenerate when the reselected note type already matches the cards', () => {
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'cloze deck' },
        {
          role: 'assistant',
          content: 'Reply',
          cards: [{ front: 'The capital is {{c1::Oslo}}', back: '' }],
        },
      ],
      initialTemplateSlug: 'cloze',
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Cloze' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('ChatPanel — add tags feedback', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  const taggableMessages = [
    {
      role: 'assistant' as const,
      content: '',
      cards: [
        { front: 'Q1', back: 'A1' },
        { front: 'Q2', back: 'A2' },
      ],
    },
  ];

  it('shows "Tags added to N cards" after a successful tag add', async () => {
    mockPost.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ tags: [['anatomy'], ['anatomy']] }),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/tag-cards',
        expect.objectContaining({
          cards: [
            { front: 'Q1', back: 'A1' },
            { front: 'Q2', back: 'A2' },
          ],
        })
      );
    });
    expect(
      await screen.findByText('Tags added to 2 cards')
    ).toBeInTheDocument();
  });

  it.each([
    ['every list is empty', { tags: [[], []], saved: false }],
    ['the server could not save them', { tags: [['a'], ['b']], saved: false }],
  ])('shows the retry error, not success, when %s', async (_label, payload) => {
    mockPost.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(payload),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    expect(
      await screen.findByText("Couldn't add tags. Try again.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Tags added to/)).not.toBeInTheDocument();
  });

  it('tells the user to download or reopen the chat, not retry, when the chat holds no matching deck', async () => {
    mockPost.mockResolvedValueOnce({
      ok: true,
      json: () =>
        Promise.resolve({
          tags: [[], []],
          saved: false,
          reason: 'no_matching_deck',
        }),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    expect(
      await screen.findByText(
        "These cards aren't in the saved chat, so tags can't be added. Download the deck now, or open this chat again from your chat list on the Chat page to tag its saved cards."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Couldn't add tags. Try again.")
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Tags added to/)).not.toBeInTheDocument();
  });

  it.each([
    ['the chat page', {}],
    [
      'the upload page',
      { cameFromUpload: true, initialPrompt: 'Make a card for Rome' },
    ],
  ])(
    'points to the chat list, not a reload, after a reply on %s whose cards were not saved',
    async (_surface, props) => {
      mockPost
        .mockResolvedValueOnce(
          makeSseResponse([
            {
              event: 'done',
              data: {
                content: 'Cards',
                conversationId: 3,
                cards: [{ front: 'Capital of Italy', back: 'Rome' }],
              },
            },
          ])
        )
        .mockResolvedValueOnce({
          ok: true,
          json: () =>
            Promise.resolve({
              tags: [[]],
              saved: false,
              reason: 'no_matching_deck',
            }),
        });
      renderChatPanel(props);

      fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
        target: { value: 'Make a card for Rome' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Add tags' }));

      await waitFor(() => {
        expect(mockPost).toHaveBeenCalledWith(
          '/api/chat/tag-cards',
          expect.objectContaining({ conversationId: 3 })
        );
      });
      expect(
        await screen.findByText(
          "These cards aren't in the saved chat, so tags can't be added. Download the deck now, or open this chat again from your chat list on the Chat page to tag its saved cards."
        )
      ).toBeInTheDocument();
      expect(screen.queryByText(/reload/i)).not.toBeInTheDocument();
    }
  );

  it('counts only the cards that got tags', async () => {
    mockPost.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ tags: [[], ['anatomy']], saved: true }),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    expect(await screen.findByText('Tags added to 1 card')).toBeInTheDocument();
  });

  it('does not show the success message when the tag add fails', async () => {
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    expect(
      await screen.findByText("Couldn't add tags. Try again.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/Tags added to/)).not.toBeInTheDocument();
  });

  it('shows the calm credits notice, not an error, when tagging hits 402', async () => {
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 402,
      json: () => Promise.resolve({ code: 'ai_credits_exhausted' }),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    expect(await screen.findByText(/out of AI credits/i)).toBeInTheDocument();
    expect(
      screen.queryByText("Couldn't add tags. Try again.")
    ).not.toBeInTheDocument();
  });

  it('says the picked AI provider is unavailable, in the app copy, when tagging hits the 409 refusal', async () => {
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: () =>
        Promise.resolve({
          code: 'ai_provider_unavailable',
          message: 'Server text that must not be shown',
        }),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    expect(
      await screen.findByText(
        "The AI provider you picked isn't available right now. No credits were used. Pick another one on your account page."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Server text that must not be shown')
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Couldn't add tags. Try again.")
    ).not.toBeInTheDocument();
  });

  it('opens the consent modal, not an error, when tagging answers consent_required', async () => {
    mockUseUserLocals.mockReturnValue({
      ...consentedLocals,
      data: {
        ...consentedLocals.data!,
        user: {
          ...consentedLocals.data!.user!,
          chat_consent_provider: 'openai',
        },
        aiProviders: { offered: ['anthropic', 'openai'], chosen: 'openai' },
      },
    } as UserLocalsReturn);
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: () => Promise.resolve({ error: 'consent_required' }),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    expect(
      await screen.findByRole('heading', {
        name: 'Chat sends your messages to OpenAI',
      })
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Couldn't add tags. Try again.")
    ).not.toBeInTheDocument();
  });

  it('shows the retry error for a 403 that is not a consent refusal', async () => {
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 403,
      json: () => Promise.resolve({ error: 'forbidden' }),
    });
    renderChatPanel({ initialMessages: taggableMessages });

    fireEvent.click(screen.getByRole('button', { name: 'Add tags' }));

    expect(
      await screen.findByText("Couldn't add tags. Try again.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', {
        name: 'Chat sends your messages to Anthropic',
      })
    ).not.toBeInTheDocument();
  });
});

describe('ChatPanel — aria-live', () => {
  it('message list container has aria-live="polite"', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Hello', conversationId: 1 } },
      ])
    );
    renderChatPanel();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Hi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => {
      const liveRegion = document.querySelector('[aria-live="polite"]');
      expect(liveRegion).not.toBeNull();
    });
  });
});

describe('ChatPanel — error announcements', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('announces a send failure to screen readers via role="alert"', async () => {
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    } as Response);
    renderChatPanel();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'What went wrong?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't send this message. Try again."
      );
    });
  });

  it('announces an attachment-type rejection via role="alert"', async () => {
    renderChatPanel();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const badFile = new File(['x'], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', { value: [badFile] });
    fireEvent.change(input);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Attach a PDF, image, Word document (.docx), ZIP, Markdown, or text file.'
      );
    });
  });
});

describe('ChatPanel', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    mockPost.mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    } as Response);
  });

  it('renders with initialPrompt pre-filled in the textarea', () => {
    renderChatPanel({
      initialPrompt: 'My PDF converted but produced 0 cards.',
    });
    const textarea = screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
    expect(textarea.value).toBe('My PDF converted but produced 0 cards.');
  });

  it('syncs the textarea when initialPrompt changes after mount', () => {
    const { rerender } = render(
      <MemoryRouter>
        <ChatPanel initialPrompt="" />
      </MemoryRouter>
    );
    const textarea = screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
    expect(textarea.value).toBe('');

    rerender(
      <MemoryRouter>
        <ChatPanel initialPrompt="Turn this into cloze cards: [paste]" />
      </MemoryRouter>
    );
    expect(textarea.value).toBe('Turn this into cloze cards: [paste]');
  });

  it('calls /api/chat/message when message is sent', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: { content: 'Here is some advice.', conversationId: 1 },
        },
      ])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'What went wrong?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/message',
        expect.objectContaining({
          content: 'What went wrong?',
        })
      );
    });
  });

  it('handles consent_required by showing the consent modal', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([{ event: 'error', data: { type: 'consent_required' } }])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Help me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: 'Chat sends your messages to Anthropic',
        })
      ).toBeInTheDocument();
    });
  });

  it('says the attached Word file could not be read on attachment_unreadable', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'attachment_unreadable' } },
      ])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Help me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(
      await screen.findByText(
        "Couldn't read an attached Word file. Try again, or attach it as a PDF."
      )
    ).toBeInTheDocument();
  });

  it('says the server is busy, not that the file is unreadable, on attachment_busy', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([{ event: 'error', data: { type: 'attachment_busy' } }])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Help me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(
      await screen.findByText(
        "We're busy and couldn't read your Word file in time. Send your message again in a moment."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Couldn't read an attached Word file. Try again, or attach it as a PDF."
      )
    ).not.toBeInTheDocument();
  });

  it('says what to change on attachment_nested_too_deeply', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'attachment_nested_too_deeply' } },
      ])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Help me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(
      await screen.findByText(
        'An attached file is too large or has too many blocks nested inside each other to read. Attach a smaller or simpler version, or paste the text into the chat.'
      )
    ).toBeInTheDocument();
  });

  it('says the picked AI provider is unavailable on ai_provider_unavailable', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'ai_provider_unavailable' } },
      ])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Help me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(
      await screen.findByText(
        "The AI provider you picked isn't available right now. No credits were used. Pick another one on your account page."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Couldn't send this message. Try again.")
    ).not.toBeInTheDocument();
  });

  it('shows a calm notice and refetches locals on ai_credits_exhausted', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'ai_credits_exhausted' } },
      ])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Help me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(consentedLocals.refetch).toHaveBeenCalled();
    });
    const notice = await screen.findByText(/out of AI credits/i);
    expect(notice).toBeInTheDocument();
    expect(notice.tagName).toBe('OUTPUT');
    expect(screen.getByRole('status')).toHaveTextContent(/out of AI credits/i);
  });

  it('offers a secondary buy-credits button in the exhausted notice', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'ai_credits_exhausted' } },
      ])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Help me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    const buyButton = await screen.findByRole('button', {
      name: 'Buy 250 credits for $5',
    });
    expect(buyButton).toBeInTheDocument();
    expect(buyButton.className).toContain('btnSecondary');
  });

  it('swaps to the upgrade panel when the server answers 402', async () => {
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 402,
      json: async () => ({ error: 'upgrade required' }),
    });

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Help me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(consentedLocals.refetch).toHaveBeenCalled();
    });
    expect(screen.queryByText('upgrade required')).not.toBeInTheDocument();
  });

  it('shows thinking pill with aria-label when loading with no streamed tokens yet', async () => {
    let resolveStream!: () => void;
    const neverEndingStream = new ReadableStream({
      start(controller) {
        resolveStream = () => controller.close();
      },
    });
    mockPost.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: neverEndingStream,
    });

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'What is spaced repetition?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(
        screen.getByRole('status', { name: 'Thinking' })
      ).toBeInTheDocument();
    });

    expect(screen.queryByText('Claude')).not.toBeInTheDocument();
    expect(document.querySelector('[class*="messageSkeleton"]')).toBeNull();

    resolveStream();
  });

  it('renders streaming caret while tokens arrive and removes it after done', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'token', data: 'Hello' },
        { event: 'token', data: ' there' },
        {
          event: 'done',
          data: { content: 'Hello there.', conversationId: 42 },
        },
      ])
    );

    renderChatPanel();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Tell me something' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(screen.getByText('Hello there.')).toBeInTheDocument();
    });

    const caret = document.querySelector(
      '[aria-hidden="true"][class*="streamingCaret"]'
    );
    expect(caret).toBeNull();
  });

  it('Esc blurs the composer textarea without clearing its value', () => {
    renderChatPanel();

    const textarea = screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Draft message' } });
    textarea.focus();
    expect(document.activeElement).toBe(textarea);

    fireEvent.keyDown(textarea, { key: 'Escape' });

    expect(document.activeElement).not.toBe(textarea);
    expect(textarea.value).toBe('Draft message');
  });

  it('Enter that confirms an IME candidate does not send the message', () => {
    renderChatPanel();

    const textarea = screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'にほんご' } });
    const notPrevented = fireEvent.keyDown(textarea, {
      key: 'Enter',
      isComposing: true,
    });

    expect(notPrevented).toBe(true);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('Enter with the IME process key code does not send the message', () => {
    renderChatPanel();

    const textarea = screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'にほんご' } });
    fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229 });

    expect(mockPost).not.toHaveBeenCalled();
  });

  it('Shift+Enter does not send the message', () => {
    renderChatPanel();

    const textarea = screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'line one' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });

    expect(mockPost).not.toHaveBeenCalled();
  });

  it('Enter still sends the message after Esc handler is added', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Reply text', conversationId: 10 } },
      ])
    );

    renderChatPanel();

    const textarea = screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Press enter to send' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: false });

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/message',
        expect.objectContaining({
          content: 'Press enter to send',
        })
      );
    });
  });
});

describe('ChatPanel — consent modal dismissal', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    mockUseUserLocals.mockReturnValue(unconsentedLocals);
  });

  it('hides the consent modal after Not now is clicked and does not auto-reopen on re-render', async () => {
    const { rerender } = render(
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>
    );

    expect(
      screen.getByRole('heading', {
        name: 'Chat sends your messages to Anthropic',
      })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    expect(
      screen.queryByRole('heading', {
        name: 'Chat sends your messages to Anthropic',
      })
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'some text' },
    });

    rerender(
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>
    );

    expect(
      screen.queryByRole('heading', {
        name: 'Chat sends your messages to Anthropic',
      })
    ).not.toBeInTheDocument();
  });

  it('asks again on Send after Not now with one provider, sends nothing and keeps the message', () => {
    mockUseUserLocals.mockReturnValue({
      ...unconsentedLocals,
      data: {
        ...unconsentedLocals.data,
        aiProviders: { offered: ['anthropic'], chosen: null },
      },
    } as UserLocalsReturn);
    renderChatPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    const box = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(box, { target: { value: 'Explain osmosis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(
      screen.getByRole('heading', {
        name: 'Chat sends your messages to Anthropic',
      })
    ).toBeInTheDocument();
    expect(box).toHaveValue('Explain osmosis');
    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPostMultipart).not.toHaveBeenCalled();
  });

  it('re-shows the consent modal when send fails with consent_required even after Not now was clicked', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([{ event: 'error', data: { type: 'consent_required' } }])
    );

    renderChatPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    expect(
      screen.queryByRole('heading', {
        name: 'Chat sends your messages to Anthropic',
      })
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'test message' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(
        screen.getByRole('heading', {
          name: 'Chat sends your messages to Anthropic',
        })
      ).toBeInTheDocument();
    });
  });
});

describe('ChatPanel — consent modal names the chosen AI provider', () => {
  function unconsentedLocalsChoosing(chosen: string | null) {
    return {
      ...unconsentedLocals,
      data: {
        ...unconsentedLocals.data!,
        aiProviders: { offered: ['anthropic', 'openai'], chosen },
      },
    } as UserLocalsReturn;
  }

  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it.each([
    ['no choice', 'Anthropic', null],
    ['Anthropic chosen', 'Anthropic', 'anthropic'],
    ['OpenAI chosen', 'OpenAI', 'openai'],
  ])('with %s, the heading names %s', (_label, company, chosen) => {
    mockUseUserLocals.mockReturnValue(unconsentedLocalsChoosing(chosen));

    renderChatPanel();

    expect(
      screen.getByRole('heading', {
        name: `Chat sends your messages to ${company}`,
      })
    ).toBeInTheDocument();
  });

  it.each([
    ['no choice', 'Anthropic', null, 'anthropic'],
    ['OpenAI chosen', 'OpenAI', 'openai', 'openai'],
    ['an unknown choice', 'Anthropic', 'not-a-provider', 'anthropic'],
  ])(
    'with %s, accepting records consent for the provider the heading names (%s)',
    async (_label, company, chosen, providerId) => {
      mockUseUserLocals.mockReturnValue(unconsentedLocalsChoosing(chosen));
      mockPost.mockResolvedValueOnce({ ok: true, status: 204 });

      renderChatPanel();

      expect(
        screen.getByRole('heading', {
          name: `Chat sends your messages to ${company}`,
        })
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Start chatting' }));
      await waitFor(() => {
        expect(mockPost).toHaveBeenCalledWith('/api/chat/consent', {
          provider: providerId,
        });
      });
    }
  );

  function consentedFor(
    consentProvider: string | null,
    chosen: string | null
  ): UserLocalsReturn {
    return {
      ...consentedLocals,
      data: {
        ...consentedLocals.data!,
        user: {
          ...consentedLocals.data!.user!,
          chat_consent_provider: consentProvider,
        },
        aiProviders: { offered: ['anthropic', 'openai'], chosen },
      },
    } as UserLocalsReturn;
  }

  it('asks again and names OpenAI when the consent was for Anthropic and OpenAI is chosen', () => {
    mockUseUserLocals.mockReturnValue(consentedFor('anthropic', 'openai'));

    renderChatPanel();

    expect(
      screen.getByRole('heading', {
        name: 'Chat sends your messages to OpenAI',
      })
    ).toBeInTheDocument();
  });

  it.each([
    ['Anthropic', 'anthropic', 'anthropic'],
    ['Anthropic with no choice', 'anthropic', null],
    ['OpenAI', 'openai', 'openai'],
  ])(
    'does not ask again when the consent covers the chosen provider (%s)',
    (_label, consentProvider, chosen) => {
      mockUseUserLocals.mockReturnValue(consentedFor(consentProvider, chosen));

      renderChatPanel();

      expect(
        screen.queryByRole('heading', { name: /Chat sends your messages to/ })
      ).not.toBeInTheDocument();
    }
  );
});

describe('ChatPanel — template selector', () => {
  const assistantWithCards = [
    { role: 'user' as const, content: '20 cards about Norway' },
    {
      role: 'assistant' as const,
      content: 'Reply',
      contentBefore: 'Here you go',
      cards: [
        { front: 'Capital?', back: 'Oslo' },
        { front: 'Peninsula?', back: 'Scandinavian' },
      ],
    },
  ];

  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    mockPatch.mockResolvedValue({ ok: true, status: 204 });
  });

  it('renders "Template: Basic" pill alongside the cards', () => {
    renderChatPanel({ initialMessages: assistantWithCards });
    expect(
      screen.getByRole('button', { name: 'Note type: Basic' })
    ).toBeInTheDocument();
  });

  it('renders the composer template selector in the empty state', () => {
    renderChatPanel();
    expect(
      screen.getByRole('button', { name: 'Note type: Basic' })
    ).toBeInTheDocument();
  });

  it('renders the template selector on the last assistant turn even with no cards', () => {
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'spring boot' },
        { role: 'assistant', content: 'Want cards on a specific area?' },
      ],
    });
    expect(
      screen.getByRole('button', { name: 'Note type: Basic' })
    ).toBeInTheDocument();
  });

  it('opens the template dropdown on click', () => {
    renderChatPanel({ initialMessages: assistantWithCards });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    expect(
      screen.getByRole('listbox', { name: 'Note type' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: /Basic \+/ })
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Cloze/ })).toBeInTheDocument();
  });

  it('changes template when a menu item is clicked', () => {
    const onTemplateChange = vi.fn();
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: { content: 'Reply', conversationId: 1, cards: [] },
        },
      ])
    );
    renderChatPanel({
      initialMessages: assistantWithCards,
      onTemplateChange,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    expect(onTemplateChange).toHaveBeenCalledWith('cloze');
  });

  it('includes templateSlug in the message API call', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Reply', conversationId: 1 } },
      ])
    );
    renderChatPanel({
      initialMessages: assistantWithCards,
      initialTemplateSlug: 'cloze',
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Make cloze cards' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/message',
        expect.objectContaining({ templateSlug: 'cloze' })
      );
    });
  });

  it('regenerates in place via the conversation endpoint when the template changes', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: 'Reply',
            conversationId: 7,
            cards: [{ front: 'New', back: 'Card' }],
          },
        },
      ])
    );
    renderChatPanel({
      initialMessages: assistantWithCards,
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/conversations/7/regenerate',
        { templateSlug: 'cloze' }
      );
    });
  });

  it('does not re-send the prior message as a new turn on template change', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: 'Reply',
            conversationId: 7,
            cards: [{ front: 'New', back: 'Card' }],
          },
        },
      ])
    );
    renderChatPanel({
      initialMessages: assistantWithCards,
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/conversations/7/regenerate',
        { templateSlug: 'cloze' }
      );
    });
    const messageCall = mockPost.mock.calls.find(
      (call) => call[0] === '/api/chat/message'
    );
    expect(messageCall).toBeUndefined();
  });

  it('replaces the target assistant message in place without appending a new one', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: 'Regenerated reply',
            conversationId: 7,
            cards: [{ front: 'Cloze front', back: 'Cloze back' }],
          },
        },
      ])
    );
    renderChatPanel({
      initialMessages: assistantWithCards,
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    await waitFor(() => {
      expect(screen.getByText('Cloze front')).toBeInTheDocument();
    });
    expect(screen.queryByText('Capital?')).not.toBeInTheDocument();
    expect(screen.getByText('20 cards about Norway')).toBeInTheDocument();
  });

  it('does not regenerate when there is no saved conversation', async () => {
    renderChatPanel({ initialMessages: assistantWithCards });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('keeps the existing cards visible while regenerating and hides Download', async () => {
    let resolveSse: (v: ReturnType<typeof makeSseResponse>) => void = () => {};
    const sseResponse = new Promise<ReturnType<typeof makeSseResponse>>(
      (res) => {
        resolveSse = res;
      }
    );
    mockPost.mockReturnValueOnce(sseResponse);

    renderChatPanel({
      initialMessages: assistantWithCards,
      initialConversationId: 7,
    });
    expect(
      screen.getByRole('button', { name: 'Download deck' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );

    await waitFor(() => {
      expect(
        screen.getByRole('status', { name: 'Switching to Cloze' })
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Capital?')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Download deck' })
    ).not.toBeInTheDocument();

    resolveSse(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: 'Reply',
            conversationId: 1,
            cards: [{ front: 'New', back: 'Card' }],
          },
        },
      ])
    );

    await waitFor(() => {
      expect(
        screen.queryByRole('status', { name: 'Switching to Cloze' })
      ).not.toBeInTheDocument();
    });
  });

  it('switches basic to basic-and-reversed without calling the server', () => {
    renderChatPanel({
      initialMessages: assistantWithCards,
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Basic \+/ }).querySelector('button')!
    );
    expect(mockPost).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Note type: Basic + Reverse' })
    ).toBeInTheDocument();
  });

  it('renders reversed duplicate rows after the instant basic-and-reversed switch', () => {
    renderChatPanel({
      initialMessages: assistantWithCards,
      initialConversationId: 7,
    });
    expect(screen.getAllByText('Oslo')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Basic \+/ }).querySelector('button')!
    );
    expect(screen.getAllByText('Oslo')).toHaveLength(2);
  });

  it('regenerates a cardless last assistant turn when the template changes', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: 'Reply',
            conversationId: 7,
            cards: [{ front: 'New', back: 'Card' }],
          },
        },
      ])
    );
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'spring boot' },
        { role: 'assistant', content: 'Want cards on a specific area?' },
      ],
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/conversations/7/regenerate',
        { templateSlug: 'cloze' }
      );
    });
  });

  it('does not regenerate when there is no assistant turn yet', () => {
    renderChatPanel({
      initialMessages: [{ role: 'user', content: 'spring boot' }],
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    expect(mockPost).not.toHaveBeenCalled();
  });
});

describe('ChatPanel — message sent analytics', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPatch.mockReset();
    mockTrack.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    mockUseUserLocals.mockReturnValue(consentedLocals);
  });

  function sentEvents() {
    return mockTrack.mock.calls.filter(
      ([name]) => name === 'chat_message_sent'
    );
  }

  it('fires chat_message_sent once with is_new_conversation true on first send', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Reply', conversationId: 1 } },
      ])
    );
    renderChatPanel();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'What is spaced repetition?' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/message',
        expect.objectContaining({ content: 'What is spaced repetition?' })
      );
    });

    const calls = sentEvents();
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ is_new_conversation: true });
  });

  it('marks is_new_conversation false when sending into an existing conversation', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Reply', conversationId: 7 } },
      ])
    );
    renderChatPanel({
      initialConversationId: 7,
      initialMessages: [
        { role: 'user', content: 'Earlier question' },
        { role: 'assistant', content: 'Earlier answer' },
      ],
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Follow-up question' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/message',
        expect.objectContaining({ content: 'Follow-up question' })
      );
    });

    const calls = sentEvents();
    expect(calls).toHaveLength(1);
    expect(calls[0][1]).toEqual({ is_new_conversation: false });
  });

  it('does not fire chat_message_sent on a template-change regenerate', async () => {
    mockPatch.mockResolvedValue({ ok: true, status: 204 });
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: 'Reply',
            conversationId: 7,
            cards: [{ front: 'New', back: 'Card' }],
          },
        },
      ])
    );
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: '20 cards about Norway' },
        {
          role: 'assistant',
          content: 'Reply',
          cards: [{ front: 'Capital?', back: 'Oslo' }],
        },
      ],
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/conversations/7/regenerate',
        { templateSlug: 'cloze' }
      );
    });

    expect(sentEvents()).toHaveLength(0);
  });
});

describe('consumeSseEvents', () => {
  function streamFromStrings(parts: string[]): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    return new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(encoder.encode(part));
        controller.close();
      },
    });
  }

  it('dispatches each complete SSE event in arrival order', async () => {
    const stream = streamFromStrings([
      'event: token\ndata: "Hi"\n\n',
      'event: done\ndata: {"content":"Hi","conversationId":1}\n\n',
    ]);
    const received: Array<[string, string]> = [];

    await consumeSseEvents(stream, (eventType, data) => {
      received.push([eventType, data]);
    });

    expect(received).toEqual([
      ['token', '"Hi"'],
      ['done', '{"content":"Hi","conversationId":1}'],
    ]);
  });

  it('reassembles an event split across two stream chunks', async () => {
    const stream = streamFromStrings(['event: tok', 'en\ndata: "split"\n\n']);
    const received: Array<[string, string]> = [];

    await consumeSseEvents(stream, (eventType, data) => {
      received.push([eventType, data]);
    });

    expect(received).toEqual([['token', '"split"']]);
  });
});

describe('ChatPanel — free-user paywall', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockTrack.mockReset();
    mockUseUserLocals.mockReturnValue(freeUserLocals);
  });

  it('replaces the composer with the upgrade panel for a free user', () => {
    renderChatPanel();

    expect(screen.getByTestId('chat-upgrade-panel')).toBeInTheDocument();
    expect(screen.getByText('Chat is part of a paid plan')).toBeInTheDocument();
    expect(
      screen.queryByRole('textbox', { name: 'Message input' })
    ).not.toBeInTheDocument();
    expect(mockTrack).toHaveBeenCalledWith('paywall_shown', {
      surface: 'chat',
    });
    expect(
      mockTrack.mock.calls.filter(([name]) => name === 'paywall_shown')
    ).toHaveLength(1);
  });

  it('keeps history readable and adds the reassurance line', () => {
    render(
      <MemoryRouter>
        <ChatPanel
          initialMessages={[
            { role: 'user', content: 'Old question' },
            { role: 'assistant', content: 'Old answer' },
          ]}
        />
      </MemoryRouter>
    );

    expect(screen.getByText('Old question')).toBeInTheDocument();
    expect(screen.getByText('Old answer')).toBeInTheDocument();
    expect(
      screen.getByText(/Your past chats stay here to read\./)
    ).toBeInTheDocument();
  });

  it('previews saved formatted cards even when a free download hits the limit', async () => {
    const cards = [
      { front: '<ul><li><P>(1): first<li>x => x</ul>', back: '<b>Example</b>' },
    ];
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 402,
      json: async () => ({
        code: 'monthly_limit',
        cards_used: 100,
        limit: 100,
        reset_on: '2027-02-01T00:00:00.000Z',
      }),
    });
    const { container } = renderChatPanel({
      initialMessages: [{ role: 'assistant', content: '', cards }],
    });
    expect(container.textContent).toContain('(1): firstx => x');
    expect(container.textContent).not.toContain('<P>');
    expect(screen.getByText('Example').tagName).toBe('B');
    fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('100');
    expect(mockPost).toHaveBeenCalledWith(
      '/api/chat/deck',
      expect.objectContaining({ cards })
    );
    expect(screen.getByText('Example')).toBeInTheDocument();
  });

  it('links the upgrade button to pricing and tracks the click', () => {
    renderChatPanel();

    const cta = screen.getByRole('link', { name: 'See plans' });
    expect(cta).toHaveAttribute('href', '/pricing/?source=chat-paywall');
    fireEvent.click(cta);
    expect(mockTrack).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'chat',
    });
  });

  it('does not open the consent modal for an unconsented free user', () => {
    mockUseUserLocals.mockReturnValue(makeLocals(null, false));
    renderChatPanel();

    expect(
      screen.queryByRole('heading', {
        name: 'Chat sends your messages to Anthropic',
      })
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-upgrade-panel')).toBeInTheDocument();
  });
});

describe('ChatPanel — file-only send', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPostMultipart.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  async function findAttachedName() {
    const removeButton = await screen.findByRole('button', {
      name: 'Remove file',
    });
    return document.getElementById(
      removeButton.getAttribute('aria-describedby') ?? ''
    );
  }

  function attachPdf(name: string) {
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['%PDF'], name, { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });
  }

  it.each([
    ['notes😀.pdf', 'notes😀.pdf'],
    [`${'x'.repeat(28)}.pdf`, `${'x'.repeat(28)}.pdf`],
    [`${'x'.repeat(40)}.pdf`, `${'x'.repeat(25)}….pdf`],
    [`${'x'.repeat(500)}.pdf`, `${'x'.repeat(25)}….pdf`],
    [`${'x'.repeat(24)}😀${'z'.repeat(10)}.pdf`, `${'x'.repeat(24)}….pdf`],
    [`${'x'.repeat(23)}😀${'z'.repeat(10)}.pdf`, `${'x'.repeat(23)}😀….pdf`],
    [`${'x'.repeat(40)}`, `${'x'.repeat(31)}…`],
    [`${'x'.repeat(30)}😀zzzz`, `${'x'.repeat(30)}…`],
    [`${'x'.repeat(29)}😀zzzz`, `${'x'.repeat(29)}😀…`],
  ])(
    'renders the attached name %s at the truncation boundary',
    async (name, expected) => {
      renderChatPanel();
      attachPdf(name);
      const chipName = await findAttachedName();
      expect(chipName?.textContent).toBe(expected);
    }
  );

  const flag = '\u{1F1F3}\u{1F1F4}';
  const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
  const technologist = '\u{1F9D1}\u{1F3FD}\u200D\u{1F4BB}';
  const thumbsUpMediumSkin = '\u{1F44D}\u{1F3FD}';
  const keycapOne = '1\uFE0F\u20E3';
  const combiningAcute = 'e\u0301';

  it.each([
    [
      'flag',
      `${'x'.repeat(23)}${flag}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(23)}….pdf`,
    ],
    [
      'flag that fits',
      `${'x'.repeat(21)}${flag}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(21)}${flag}….pdf`,
    ],
    [
      'flag without extension',
      `${'x'.repeat(29)}${flag}zzzz`,
      `${'x'.repeat(29)}…`,
    ],
    [
      'ZWJ family',
      `${'x'.repeat(20)}${family}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(20)}….pdf`,
    ],
    [
      'ZWJ profession with skin tone',
      `${'x'.repeat(21)}${technologist}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(21)}….pdf`,
    ],
    [
      'skin tone modifier',
      `${'x'.repeat(23)}${thumbsUpMediumSkin}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(23)}….pdf`,
    ],
    [
      'keycap',
      `${'x'.repeat(23)}${keycapOne}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(23)}….pdf`,
    ],
    [
      'combining accent',
      `${'x'.repeat(24)}${combiningAcute}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(24)}….pdf`,
    ],
    [
      'ZWJ family that fits',
      `${'x'.repeat(17)}${family}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(17)}${family}….pdf`,
    ],
    [
      'combining accent that fits',
      `${'x'.repeat(23)}${combiningAcute}${'z'.repeat(10)}.pdf`,
      `${'x'.repeat(23)}${combiningAcute}….pdf`,
    ],
  ])(
    'keeps a %s whole when the attached name is shortened',
    async (_kind, name, expected) => {
      renderChatPanel();
      attachPdf(name);
      const chipName = await findAttachedName();
      expect(chipName?.textContent).toBe(expected);
    }
  );

  describe('without Intl.Segmenter', () => {
    const originalSegmenter = Intl.Segmenter;

    beforeEach(() => {
      (Intl as unknown as { Segmenter?: unknown }).Segmenter = undefined;
    });

    afterEach(() => {
      (Intl as unknown as { Segmenter?: unknown }).Segmenter =
        originalSegmenter;
    });

    it('still loads the module', async () => {
      vi.resetModules();
      const loaded = await import('./ChatPanel');
      expect(typeof loaded.default).toBe('function');
    });

    it('shortens a name without splitting a surrogate pair', async () => {
      renderChatPanel();
      const name = `${'x'.repeat(23)}😀${'z'.repeat(10)}.pdf`;
      attachPdf(name);
      const chipName = await findAttachedName();
      expect(chipName?.textContent).toBe(`${'x'.repeat(23)}😀….pdf`);
    });
  });

  it('sends a file with no text as the default instruction', async () => {
    mockPostMultipart.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Cards', conversationId: 1 } },
      ])
    );
    renderChatPanel();
    attachPdf('notes.pdf');
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes.pdf',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(mockPostMultipart).toHaveBeenCalled();
    });
    const formData = mockPostMultipart.mock.calls[0][1] as FormData;
    expect(formData.get('content')).toBe(
      'Create flashcards from the attached file.'
    );
  });

  it('draws the attachment icon as a hidden svg and keeps the chip controls named', async () => {
    renderChatPanel();
    attachPdf('notes.pdf');
    const remove = await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes.pdf',
    });
    const chip = remove.closest('li, div') as HTMLElement;
    const icon = chip.querySelector('svg');
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(chip.textContent).not.toMatch(/📄|🖼/);
    expect(screen.getByText('notes.pdf')).toBeInTheDocument();
  });

  it('shows the retention hint while a file is attached', async () => {
    renderChatPanel();
    expect(
      screen.queryByText('Attachments are kept for 90 days')
    ).not.toBeInTheDocument();

    attachPdf('notes.pdf');
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes.pdf',
    });

    expect(
      screen.getByText('Attachments are kept for 90 days')
    ).toBeInTheDocument();
  });

  it('shows the default instruction as the user message bubble', async () => {
    mockPostMultipart.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Cards', conversationId: 1 } },
      ])
    );
    renderChatPanel();
    attachPdf('notes.pdf');
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes.pdf',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(
        screen.getByText('Create flashcards from the attached file.')
      ).toBeInTheDocument();
    });
  });
});

describe('ChatPanel — regenerate with attachments', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('explains that attached files cannot be reused when regenerate refuses', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'attachments_not_replayable' } },
      ])
    );
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'Create flashcards from the attached file.' },
        {
          role: 'assistant',
          content: 'Reply',
          cards: [{ front: 'Capital?', back: 'Oslo' }],
        },
      ],
      initialTemplateSlug: 'basic',
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    await waitFor(() => {
      expect(
        screen.getByText(
          "Regenerate can't reuse attached files: attachments are kept for 90 days. Re-attach the file and send a new message."
        )
      ).toBeInTheDocument();
    });
  });

  it('says the picked AI provider is unavailable when regenerate is refused', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'ai_provider_unavailable' } },
      ])
    );
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'Create flashcards from my notes.' },
        {
          role: 'assistant',
          content: 'Reply',
          cards: [{ front: 'Capital?', back: 'Oslo' }],
        },
      ],
      initialTemplateSlug: 'basic',
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    expect(
      await screen.findByText(
        "The AI provider you picked isn't available right now. No credits were used. Pick another one on your account page."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Couldn't rebuild your cards. Try again.")
    ).not.toBeInTheDocument();
  });

  it('says the text file was too long when regenerate refuses for that reason', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'error',
          data: { type: 'attachments_not_replayable', reason: 'text_too_long' },
        },
      ])
    );
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'Make cards from my long notes.' },
        {
          role: 'assistant',
          content: 'Reply',
          cards: [{ front: 'Capital?', back: 'Oslo' }],
        },
      ],
      initialTemplateSlug: 'basic',
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    expect(
      await screen.findByText(
        "Regenerate can't reuse the text from your attached files: it is too long to keep in full. Re-attach the files and send a new message."
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Capital?')).toBeInTheDocument();
  });
});

describe('ChatPanel — regenerate after an unanswered message', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('keeps the earlier cards and asks to resend when regenerate refuses', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'error', data: { type: 'regenerate_unanswered_turn' } },
      ])
    );
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'Study France' },
        {
          role: 'assistant',
          content: 'Reply',
          cards: [{ front: 'Capital?', back: 'Paris' }],
        },
      ],
      initialTemplateSlug: 'basic',
      initialConversationId: 7,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Basic' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    await waitFor(() => {
      expect(
        screen.getByText(
          "Your last message has no reply yet, so the cards above can't be rebuilt. Send that message again first."
        )
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Capital?')).toBeInTheDocument();
  });
});

describe('ChatPanel — typed note type requests', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPatch.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('adopts the produced note type and skips regenerate on reselect', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: '```json\n[{"front":"X is {{c1::Y}}.","back":""}]\n```',
            conversationId: 7,
            cards: [{ front: 'X is {{c1::Y}}.', back: '' }],
          },
        },
      ])
    );
    renderChatPanel({ initialTemplateSlug: 'basic', initialConversationId: 7 });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'cloze please' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith(
        '/api/chat/conversations/7/template',
        { templateSlug: 'cloze' }
      );
    });

    mockPost.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Note type: Cloze' }));
    fireEvent.click(
      screen.getByRole('option', { name: /Cloze/ }).querySelector('button')!
    );
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('shows exactly one note type control once an assistant reply exists', () => {
    renderChatPanel({
      initialMessages: [
        { role: 'user', content: 'q' },
        {
          role: 'assistant',
          content: 'r',
          cards: [{ front: 'a', back: 'b' }],
        },
      ],
    });
    expect(screen.getAllByRole('button', { name: /Note type/ })).toHaveLength(
      1
    );
  });
});

describe('ChatPanel — history sent with a message', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPostMultipart.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  function typeAndSend(text: string) {
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: text },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  }

  it.each([
    ['the chat page', {}],
    [
      'the upload page',
      { cameFromUpload: true, initialPrompt: 'Make a card for Rome' },
    ],
  ])(
    'leaves the first prompt out of history on a new chat from %s',
    async (_surface, props) => {
      mockPost.mockResolvedValueOnce(
        makeSseResponse([
          { event: 'done', data: { content: 'Cards', conversationId: 1 } },
        ])
      );
      renderChatPanel(props);

      typeAndSend('Make a card for Rome');

      await waitFor(() => {
        expect(mockPost).toHaveBeenCalledWith(
          '/api/chat/message',
          expect.objectContaining({
            content: 'Make a card for Rome',
            history: [],
          })
        );
      });
    }
  );

  it('leaves the first prompt out of history when a file is attached', async () => {
    mockPostMultipart.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Cards', conversationId: 1 } },
      ])
    );
    renderChatPanel();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' })],
      },
    });
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes.pdf',
    });

    typeAndSend('Make a card for Rome');

    await waitFor(() => {
      expect(mockPostMultipart).toHaveBeenCalled();
    });
    const formData = mockPostMultipart.mock.calls[0][1] as FormData;
    expect(formData.get('content')).toBe('Make a card for Rome');
    expect(JSON.parse(formData.get('history') as string)).toEqual([]);
  });

  it('sends earlier turns once when the same prompt is repeated', async () => {
    mockPost
      .mockResolvedValueOnce(
        makeSseResponse([
          {
            event: 'done',
            data: { content: 'First reply', conversationId: 1 },
          },
        ])
      )
      .mockResolvedValueOnce(
        makeSseResponse([
          {
            event: 'done',
            data: { content: 'Second reply', conversationId: 1 },
          },
        ])
      );
    renderChatPanel();

    typeAndSend('Make a card for Rome');
    await screen.findByText('First reply');
    typeAndSend('Make a card for Rome');

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledTimes(2);
    });
    expect(mockPost.mock.calls[1][1]).toMatchObject({
      content: 'Make a card for Rome',
      conversationId: 1,
      history: [
        { role: 'user', content: 'Make a card for Rome' },
        { role: 'assistant', content: 'First reply' },
      ],
    });
  });
});

describe('ChatPanel — a failed send keeps the submission', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPostMultipart.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    mockPatch.mockResolvedValue({ ok: true, status: 204 });
  });

  function messageInput() {
    return screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
  }

  it('puts the prompt back and drops the unsent bubble after an HTTP 500', async () => {
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    } as Response);
    renderChatPanel();
    fireEvent.change(messageInput(), { target: { value: 'Explain osmosis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't send this message. Try again."
      );
    });
    expect(messageInput().value).toBe('Explain osmosis');
    expect(screen.queryByLabelText('User message')).not.toBeInTheDocument();
  });

  it('puts the prompt back and drops the unsent bubble after an HTTP 402', async () => {
    mockPost.mockResolvedValueOnce({
      ok: false,
      status: 402,
      json: () => Promise.resolve({}),
    } as Response);
    renderChatPanel();
    fireEvent.change(messageInput(), { target: { value: 'Explain osmosis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(messageInput().value).toBe('Explain osmosis');
    });
    expect(screen.queryByLabelText('User message')).not.toBeInTheDocument();
  });

  it('puts the prompt back and drops the unsent bubble when a 200 response has no body', async () => {
    mockPost.mockResolvedValueOnce({
      ok: true,
      status: 200,
      body: null,
    } as Response);
    renderChatPanel();
    fireEvent.change(messageInput(), { target: { value: 'Explain osmosis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't send this message. Try again."
      );
    });
    expect(messageInput().value).toBe('Explain osmosis');
    expect(screen.queryByLabelText('User message')).not.toBeInTheDocument();
  });

  it('leaves the composer empty after an SSE error from a 200 stream', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([{ event: 'error', data: { type: 'unknown_failure' } }])
    );
    renderChatPanel();
    fireEvent.change(messageInput(), { target: { value: 'Explain osmosis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't send this message. Try again."
      );
    });
    expect(messageInput().value).toBe('');
  });

  it('puts the prompt back after a network rejection', async () => {
    mockPost.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderChatPanel();
    fireEvent.change(messageInput(), { target: { value: 'Explain osmosis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't send this message. Try again."
      );
    });
    expect(messageInput().value).toBe('Explain osmosis');
  });

  it('keeps the attached files after a failed multipart send', async () => {
    mockPostMultipart.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    } as Response);
    renderChatPanel();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const pdf = new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' });
    Object.defineProperty(input, 'files', { value: [pdf] });
    fireEvent.change(input);
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes.pdf',
    });
    fireEvent.change(messageInput(), { target: { value: 'Cards please' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't send this message. Try again."
      );
    });
    expect(
      screen.getByRole('button', {
        name: 'Remove file',
        description: 'notes.pdf',
      })
    ).toBeInTheDocument();
    expect(messageInput().value).toBe('Cards please');
  });

  it('does not show the drop overlay while a send is pending', async () => {
    mockPostMultipart.mockReturnValueOnce(new Promise<Response>(() => {}));
    renderChatPanel();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(['notes'], 'sent.txt', { type: '' })] },
    });
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'sent.txt',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mockPostMultipart).toHaveBeenCalledTimes(1));

    fireEvent.dragOver(
      screen.getByRole('region', { name: 'Chat composer with file drop zone' })
    );

    expect(screen.queryByText('Drop to attach')).toBeNull();
  });

  it('ignores files dropped while a reply streams, so a failed send keeps at most 5', async () => {
    let failSend: () => void = () => {};
    mockPostMultipart.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        failSend = () =>
          resolve({
            ok: false,
            status: 500,
            json: () => Promise.resolve({}),
          } as Response);
      })
    );
    renderChatPanel();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const sentFiles = Array.from(
      { length: 3 },
      (_, i) => new File(['notes'], `sent${i + 1}.txt`, { type: '' })
    );
    fireEvent.change(input, { target: { files: sentFiles } });
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'sent3.txt',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mockPostMultipart).toHaveBeenCalledTimes(1));

    const droppedFiles = Array.from(
      { length: 5 },
      (_, i) => new File(['notes'], `dropped${i + 1}.txt`, { type: '' })
    );
    fireEvent.drop(
      screen.getByRole('region', { name: 'Chat composer with file drop zone' }),
      { dataTransfer: { files: droppedFiles } }
    );
    failSend();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't send this message. Try again."
      );
    });
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(3);
    expect(
      screen.queryByRole('button', {
        name: 'Remove file',
        description: /^dropped/,
      })
    ).not.toBeInTheDocument();
  });
});

describe('ChatPanel — a follow-up typed while a reply streams', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPatch.mockReset();
    mockPatch.mockResolvedValue({ ok: true, status: 204 });
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  function messageInput() {
    return screen.getByRole('textbox', {
      name: 'Message input',
    }) as HTMLTextAreaElement;
  }

  function draftPatches() {
    return mockPatch.mock.calls.filter(
      ([url]) => url === '/api/chat/conversations/7/draft'
    );
  }

  it('sends a null draft when the follow-up is cleared after the reply', async () => {
    const encoder = new TextEncoder();
    let finishStream: () => void = () => {};
    const body = new ReadableStream({
      start(controller) {
        finishStream = () => {
          controller.enqueue(
            encoder.encode(
              `event: done\ndata: ${JSON.stringify({ content: 'Reply to A', conversationId: 7 })}\n\n`
            )
          );
          controller.close();
        };
      },
    });
    mockPost.mockResolvedValueOnce({ ok: true, status: 200, body });
    renderChatPanel({
      initialConversationId: 7,
      initialMessages: [
        { role: 'user', content: 'Earlier question' },
        { role: 'assistant', content: 'Earlier answer' },
      ],
    });

    fireEvent.change(messageInput(), { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));

    fireEvent.change(messageInput(), { target: { value: 'B' } });
    await waitFor(
      () => {
        expect(draftPatches().at(-1)).toEqual([
          '/api/chat/conversations/7/draft',
          { content: 'B' },
        ]);
      },
      { timeout: 2000 }
    );

    finishStream();
    await screen.findByText('Reply to A');
    const patchesBeforeClear = draftPatches().length;

    fireEvent.change(messageInput(), { target: { value: '' } });
    await waitFor(
      () => {
        expect(draftPatches().slice(patchesBeforeClear)).toEqual([
          ['/api/chat/conversations/7/draft', { content: null }],
        ]);
      },
      { timeout: 2000 }
    );
  });
});

describe('ChatPanel — attachment type and count checks', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPostMultipart.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  function pick(files: File[]) {
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { files } });
  }

  function drop(files: File[]) {
    fireEvent.drop(
      screen.getByRole('region', { name: 'Chat composer with file drop zone' }),
      { dataTransfer: { files } }
    );
  }

  function textFiles(count: number, prefix = 'notes') {
    return Array.from(
      { length: count },
      (_, i) => new File(['notes'], `${prefix}${i + 1}.txt`, { type: '' })
    );
  }

  it.each([
    ['notes.md', '', 'text/markdown'],
    ['NOTES.MD', '', 'text/markdown'],
    ['notes.txt', '', 'text/plain'],
    [
      'notes.docx',
      '',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ],
    ['notes.zip', '', 'application/zip'],
    ['notes.zip', 'application/x-zip-compressed', 'application/zip'],
    ['notes.md', 'text/x-markdown', 'text/markdown'],
    ['notes.pdf', 'application/pdf', 'application/pdf'],
  ])(
    'attaches %s with browser type "%s" and sends it as %s',
    async (name, browserType, expectedType) => {
      mockPostMultipart.mockResolvedValueOnce(
        makeSseResponse([
          { event: 'done', data: { content: 'Cards', conversationId: 1 } },
        ])
      );
      renderChatPanel();
      pick([new File(['notes'], name, { type: browserType })]);
      await screen.findByRole('button', {
        name: 'Remove file',
        description: name,
      });

      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

      await waitFor(() => {
        expect(mockPostMultipart).toHaveBeenCalled();
      });
      const formData = mockPostMultipart.mock.calls[0][1] as FormData;
      const sent = formData.getAll('files') as File[];
      expect(sent.map((f) => [f.name, f.type])).toEqual([[name, expectedType]]);
    }
  );

  it('attaches a dropped Markdown file with an empty browser type', async () => {
    renderChatPanel();
    drop([new File(['notes'], 'notes.md', { type: '' })]);
    expect(
      await screen.findByRole('button', {
        name: 'Remove file',
        description: 'notes.md',
      })
    ).toBeInTheDocument();
  });

  it('names every supported format when a file type is rejected', async () => {
    renderChatPanel();
    pick([new File(['x'], 'clip.mp4', { type: 'video/mp4' })]);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't attach clip.mp4. Attach a PDF, image, Word document (.docx), ZIP, Markdown, or text file."
    );
  });

  it('refuses a file with no extension and an empty browser type', async () => {
    renderChatPanel();
    pick([new File(['x'], 'README', { type: '' })]);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't attach README. Attach a PDF, image, Word document (.docx), ZIP, Markdown, or text file."
    );
    expect(
      screen.queryByRole('button', {
        name: 'Remove file',
        description: 'README',
      })
    ).not.toBeInTheDocument();
  });

  it('refuses a legacy .doc file and names .docx as the Word format', async () => {
    renderChatPanel();
    pick([new File(['x'], 'report.doc', { type: 'application/msword' })]);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't attach report.doc. Attach a PDF, image, Word document (.docx), ZIP, Markdown, or text file."
    );
    expect(
      screen.queryByRole('button', {
        name: 'Remove file',
        description: 'report.doc',
      })
    ).not.toBeInTheDocument();
  });

  it('asks to remove some files when several are dropped with no room left', async () => {
    renderChatPanel();
    pick(textFiles(5));
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes5.txt',
    });
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeDisabled();

    drop(textFiles(2, 'extra'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't attach 2 files. A message carries up to 5 files. Remove some files to make room."
    );
    expect(
      screen.queryByRole('button', {
        name: 'Remove file',
        description: /^extra/,
      })
    ).not.toBeInTheDocument();
  });

  it('refuses six picked files with a count message and attaches none', async () => {
    renderChatPanel();
    pick(textFiles(6));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't attach 6 files. A message carries up to 5 files, and there's room for 5 more."
    );
    expect(
      screen.queryByRole('button', {
        name: 'Remove file',
        description: /^notes/,
      })
    ).not.toBeInTheDocument();
  });

  it('keeps the four attached files when two more are picked', async () => {
    renderChatPanel();
    pick(textFiles(4));
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes4.txt',
    });

    pick(textFiles(2, 'extra'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't attach 2 files. A message carries up to 5 files, and there's room for 1 more."
    );
    expect(
      screen.getAllByRole('button', {
        name: 'Remove file',
        description: /^notes/,
      })
    ).toHaveLength(4);
    expect(
      screen.queryByRole('button', {
        name: 'Remove file',
        description: /^extra/,
      })
    ).not.toBeInTheDocument();
  });

  it('refuses a drop past the limit and accepts one after a file is removed', async () => {
    renderChatPanel();
    pick(textFiles(5));
    await screen.findByRole('button', {
      name: 'Remove file',
      description: 'notes5.txt',
    });

    drop([new File(['notes'], 'extra.md', { type: '' })]);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Can't attach 1 file. A message carries up to 5 files. Remove one to attach another."
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove file',
        description: 'notes1.txt',
      })
    );
    drop([new File(['notes'], 'extra.md', { type: '' })]);

    expect(
      await screen.findByRole('button', {
        name: 'Remove file',
        description: 'extra.md',
      })
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ChatPanel AI provider', () => {
  const BOTH = ['anthropic', 'openai'];
  const offering = (
    chosen: string | null,
    offered: string[] = BOTH
  ): UserLocalsReturn =>
    ({
      ...consentedLocals,
      data: { ...consentedLocals.data, aiProviders: { offered, chosen } },
    }) as unknown as UserLocalsReturn;
  const provider = () => screen.queryByRole('button', { name: /AI provider/ });
  const tree = (props: React.ComponentProps<typeof ChatPanel> = {}) => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ChatPanel {...props} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient();
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const stubSave = (status: number) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
    vi.mocked(put).mockImplementation(async () => {
      if (status === 200) mockUseUserLocals.mockReturnValue(offering('openai'));
      return new Response('{}', { status });
    });
  };

  it('shows no provider with one offered', () => {
    mockUseUserLocals.mockReturnValue(offering(null, ['anthropic']));
    render(tree());
    expect(provider()).toBeNull();
  });

  it('shows no provider to a signed-out visitor', () => {
    const session = offering(null);
    mockUseUserLocals.mockReturnValue({
      ...session,
      data: { ...session.data, user: undefined },
    } as unknown as UserLocalsReturn);
    render(tree());
    expect(provider()).toBeNull();
  });

  it('names the new provider after saving and keeps the typed message', async () => {
    mockUseUserLocals.mockReturnValue(offering(null));
    stubSave(200);
    const { rerender } = render(tree());
    const box = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(box, { target: { value: 'Explain osmosis' } });
    expect(provider()).toHaveTextContent('Anthropic');

    fireEvent.click(provider()!);
    fireEvent.click(screen.getByRole('radio', { name: /OpenAI/ }));
    await screen.findByText(/^AI is off for uploads/);
    rerender(tree());
    expect(screen.getByText(/^Saved\. OpenAI writes/)).toBeInTheDocument();

    expect(put).toHaveBeenCalledWith(
      expect.stringContaining('users/ai-provider'),
      { provider: 'openai' }
    );
    expect(provider()).toHaveTextContent('OpenAI');
    expect(screen.getByRole('textbox', { name: 'Message input' })).toHaveValue(
      'Explain osmosis'
    );
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('stops saying AI is off for uploads once the upload page turns it on', async () => {
    mockUseUserLocals.mockReturnValue(offering(null));
    stubSave(200);
    const { rerender } = render(tree());
    fireEvent.click(provider()!);
    fireEvent.click(screen.getByRole('radio', { name: /OpenAI/ }));
    await screen.findByText(/^AI is off for uploads/);

    rerender(tree({ uploadAiOn: true }));
    expect(screen.queryByText(/^AI is off for uploads/)).toBeNull();
  });

  it('says when saving failed and keeps the provider', async () => {
    mockUseUserLocals.mockReturnValue(offering(null));
    stubSave(500);
    render(tree());
    fireEvent.click(provider()!);
    fireEvent.click(screen.getByRole('radio', { name: /OpenAI/ }));
    expect(
      await screen.findByText(/Couldn't save your choice/)
    ).toBeInTheDocument();
    expect(provider()).toHaveTextContent('Anthropic');
  });

  it('keeps the provider by the message box once the chat has answers, locked while one is being written', async () => {
    const session = offering('openai');
    mockUseUserLocals.mockReturnValue({
      ...session,
      data: {
        ...session.data,
        user: { ...session.data!.user!, chat_consent_provider: 'openai' },
      },
    } as UserLocalsReturn);
    mockPost.mockReturnValue(new Promise(() => {}));
    render(
      tree({
        initialMessages: [
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Hello' },
        ] as React.ComponentProps<typeof ChatPanel>['initialMessages'],
      })
    );
    expect(provider()).toHaveTextContent('OpenAI');
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'More' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(provider()).toBeDisabled());
  });
});

describe('Chat study flow', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPatch.mockResolvedValue({ ok: true });
    mockPostMultipart.mockReset();
  });

  it('renders formatted cards from a paid inline upload chat', async () => {
    const fn = '<P>(x: P): <P>(y: P) => P => y => y';
    const cards = [
      { front: '<ul><li>' + fn + '</li></ul>', back: '<b>Callback</b>' },
    ];
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Cards', cards, conversationId: 1 } },
      ])
    );
    const { container } = renderChatPanel({
      cameFromUpload: true,
      initialPrompt: 'Review this example',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect((await screen.findByText('Callback')).tagName).toBe('B');
    expect(container.textContent).toContain(fn);
    expect(
      screen.getByRole('button', { name: 'Download deck' })
    ).toBeInTheDocument();
  });

  it('keeps the note type in the composer when a reply contains only prose', () => {
    renderChatPanel({
      initialMessages: [
        { role: 'assistant', content: 'Which topic?', cards: [] },
      ],
    });
    expect(screen.getByText('Which topic?')).toBeInTheDocument();
    const control = screen.getByRole('button', { name: 'Note type: Basic' });
    expect(
      screen.getByRole('region', { name: /Chat composer/ })
    ).toContainElement(control);
    expect(
      screen.queryByRole('button', { name: 'Download deck' })
    ).not.toBeInTheDocument();
    fireEvent.keyDown(control, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(control).toHaveFocus();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('keeps Markdown images inert in the introduction to a quiz', () => {
    const { container } = renderChatPanel({
      initialMessages: [
        {
          role: 'assistant',
          content: '',
          contentBefore: '![Study diagram](https://example.test/image.png)',
          cards: [
            {
              front: 'Which one?',
              back: '',
              options: ['A', 'B', 'C', 'D'],
              correctIndex: 0,
            },
          ],
        },
      ],
    });
    expect(screen.getByText('Study diagram')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('preserves files and instructions after a blank extract', async () => {
    mockPostMultipart.mockResolvedValueOnce(
      makeSseResponse([{ event: 'error', data: { type: 'attachment_empty' } }])
    );
    renderChatPanel({ initialPrompt: 'Use this outline' });
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File([' '], 'empty.txt', { type: 'text/plain' })] },
    });
    await screen.findByRole('button', { name: 'Remove file' });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'no readable text'
    );
    expect(screen.getByRole('textbox', { name: 'Message input' })).toHaveValue(
      'Use this outline'
    );
    expect(
      screen.getByRole('button', {
        name: 'Remove file',
        description: 'empty.txt',
      })
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('User message')).not.toBeInTheDocument();
  });

  it('shows a warning on an interrupted stream without silently sending again', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([{ event: 'token', data: 'Partial' }])
    );
    renderChatPanel({ initialPrompt: 'Explain cells' });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'reply was interrupted'
    );
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('uses the deck title for a new chat started by attaching a file and keeps ruby intact in the download', async () => {
    const onConversationCreated = vi.fn();
    const cards = [{ front: '<ruby>日<rt>にち</rt></ruby>', back: 'Day' }];
    mockPostMultipart.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: { conversationId: 15, content: '', deckName: 'Days', cards },
        },
      ])
    );
    mockPost.mockResolvedValueOnce({ ok: true, blob: async () => new Blob() });
    Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:test'),
      revokeObjectURL: vi.fn(),
    });
    renderChatPanel({ onConversationCreated });
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: {
        files: [new File(['Day'], 'days.txt', { type: 'text/plain' })],
      },
    });
    await screen.findByRole('button', { name: 'Remove file' });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect((await screen.findByText('にち')).tagName).toBe('RT');
    expect(onConversationCreated).toHaveBeenCalledWith(15, 'Days');
    expect(mockPatch).toHaveBeenCalledWith('/api/chat/conversations/15', {
      title: 'Days',
    });
    expect(screen.getByText('File attached')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
    expect(screen.getByRole('textbox', { name: 'Deck name' })).toHaveValue(
      'Days'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(
        '/api/chat/deck',
        expect.objectContaining({ cards })
      )
    );
  });
});
