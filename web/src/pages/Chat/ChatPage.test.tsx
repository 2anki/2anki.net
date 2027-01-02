import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ChatPage from './ChatPage';

window.HTMLElement.prototype.scrollIntoView = vi.fn();

function renderChatPage(path = '/chat') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/chat" element={<ChatPage />} />
      </Routes>
    </MemoryRouter>
  );
}

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: {
      locals: { owner: 1, patreon: false, subscriber: true },
      user: { patreon: false, chat_consent_at: '2026-01-01T00:00:00.000Z' },
    },
    refetch: vi.fn(),
  }),
}));

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
  postMultipart: vi.fn(),
  get: vi.fn().mockResolvedValue({ used: 0, limit: 20 }),
  del: vi.fn(),
  patch: vi.fn(),
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

import { del, get, patch, post, postMultipart } from '../../lib/backend/api';
import { track } from '../../lib/analytics/track';

const mockPost = post as ReturnType<typeof vi.fn>;
const mockGet = get as ReturnType<typeof vi.fn>;
const mockPostMultipart = postMultipart as ReturnType<typeof vi.fn>;
const mockDel = del as ReturnType<typeof vi.fn>;
const mockTrack = track as ReturnType<typeof vi.fn>;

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

describe('ChatPage', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockPostMultipart.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
    mockPost.mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    } as Response);
  });

  it('renders the empty state heading', () => {
    renderChatPage();
    expect(
      screen.getByRole('heading', { name: 'What are you studying?' })
    ).toBeInTheDocument();
  });

  it('renders CardPreview when assistant message has cards', async () => {
    const cards = [
      { front: 'Q1', back: 'A1' },
      { front: 'Q2', back: 'A2' },
    ];
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: {
            content: 'Here are cards:\n```json\n[]\n```\nDone!',
            contentBefore: 'Here are cards:',
            contentAfter: 'Done!',
            cards,
          },
        },
      ])
    );

    renderChatPage();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Make cards' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(screen.getByText('2')).toBeInTheDocument();
    });

    expect(screen.getByText('Q1')).toBeInTheDocument();
    expect(screen.getByText('A1')).toBeInTheDocument();
    expect(screen.getByText('Here are cards:')).toBeInTheDocument();
    expect(screen.getByText('Done!')).toBeInTheDocument();
  });

  it('renders plain text for assistant message without cards', async () => {
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        {
          event: 'done',
          data: { content: 'Photosynthesis is the process...' },
        },
      ])
    );

    renderChatPage();

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Explain photosynthesis' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(
        screen.getByText('Photosynthesis is the process...')
      ).toBeInTheDocument();
    });

    expect(screen.queryByText('Download deck')).not.toBeInTheDocument();
  });

  it('shows Writing your cards indicator and hides JSON while streaming cards', async () => {
    const cards = [{ front: 'Q1', back: 'A1' }];
    const encoder = new TextEncoder();
    let enqueue!: (chunk: Uint8Array) => void;
    let close!: () => void;
    const stream = new ReadableStream({
      start(controller) {
        enqueue = (c) => controller.enqueue(c);
        close = () => controller.close();
      },
    });
    mockPost.mockResolvedValueOnce({ ok: true, status: 200, body: stream });

    renderChatPage();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Make cards' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    enqueue(encoder.encode('event: token\ndata: "Here are your cards:"\n\n'));
    enqueue(encoder.encode('event: token\ndata: "\\n```json"\n\n'));
    enqueue(
      encoder.encode(
        'event: token\ndata: "[{\\"front\\":\\"Q1\\",\\"back\\":\\"A1\\"}]"\n\n'
      )
    );

    await waitFor(() => {
      expect(screen.getByText('Writing your cards')).toBeInTheDocument();
    });
    expect(screen.queryByText(/```json/)).not.toBeInTheDocument();

    enqueue(
      encoder.encode(
        `event: done\ndata: ${JSON.stringify({
          content:
            'Here are your cards:\n```json\n[{"front":"Q1","back":"A1"}]\n```',
          contentBefore: 'Here are your cards:',
          cards,
        })}\n\n`
      )
    );
    close();

    await waitFor(() => {
      expect(screen.getByText('Q1')).toBeInTheDocument();
    });
    expect(screen.queryByText('Writing your cards')).not.toBeInTheDocument();
  });

  it('does not collapse short user messages', async () => {
    renderChatPage();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Short message' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(
      screen.queryByRole('button', { name: 'Show full message' })
    ).not.toBeInTheDocument();
  });

  it('collapses long user messages and shows expand toggle', () => {
    renderChatPage();
    const longContent = 'x'.repeat(601);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: longContent },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(
      screen.getByRole('button', { name: 'Show full message' })
    ).toBeInTheDocument();
  });

  it('toggles long message between collapsed and expanded', () => {
    renderChatPage();
    const longContent = 'x'.repeat(601);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: longContent },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    const toggle = screen.getByRole('button', { name: 'Show full message' });
    fireEvent.click(toggle);
    expect(
      screen.getByRole('button', { name: 'Show less' })
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(
      screen.getByRole('button', { name: 'Show full message' })
    ).toBeInTheDocument();
  });

  it('does not call the removed usage endpoint on mount', async () => {
    renderChatPage();

    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith('/api/chat/conversations', {
        redirect: false,
      });
    });
    expect(mockGet).not.toHaveBeenCalledWith('/api/chat/usage', {
      redirect: false,
    });
  });

  it('shows paperclip button in the composer', () => {
    renderChatPage();
    expect(
      screen.getByRole('button', { name: 'Attach files' })
    ).toBeInTheDocument();
  });

  it('shows chip when a valid file is attached via input', async () => {
    renderChatPage();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['%PDF-1.4'], 'lecture.pdf', {
      type: 'application/pdf',
    });
    Object.defineProperty(input, 'files', {
      value: [file],
      configurable: true,
    });
    fireEvent.change(input);

    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: 'Remove file',
          description: 'lecture.pdf',
        })
      ).toBeInTheDocument();
    });
  });

  it('shows a chip for a .docx, which the server has always accepted', async () => {
    renderChatPage();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['data'], 'lecture.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    Object.defineProperty(input, 'files', {
      value: [file],
      configurable: true,
    });
    fireEvent.change(input);

    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: 'Remove file',
          description: 'lecture.docx',
        })
      ).toBeInTheDocument();
    });
  });

  it('shows error when file type is not allowed', async () => {
    renderChatPage();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['data'], 'clip.mp4', { type: 'video/mp4' });
    Object.defineProperty(input, 'files', {
      value: [file],
      configurable: true,
    });
    fireEvent.change(input);

    await waitFor(() => {
      expect(screen.getByText(/Can't attach clip.mp4/)).toBeInTheDocument();
    });
  });

  it('removes chip when the remove button is clicked', async () => {
    renderChatPage();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['%PDF-1.4'], 'notes.pdf', {
      type: 'application/pdf',
    });
    Object.defineProperty(input, 'files', {
      value: [file],
      configurable: true,
    });
    fireEvent.change(input);

    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: 'Remove file',
          description: 'notes.pdf',
        })
      ).toBeInTheDocument();
    });

    const removeBtn = screen.getByRole('button', {
      name: 'Remove file',
      description: 'notes.pdf',
    });
    fireEvent.click(removeBtn);

    await waitFor(() => {
      expect(
        screen.queryByRole('button', {
          name: 'Remove file',
          description: 'notes.pdf',
        })
      ).not.toBeInTheDocument();
    });
  });

  it('uses postMultipart when files are attached', async () => {
    mockPostMultipart.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Answer', conversationId: 1 } },
      ])
    );

    renderChatPage();
    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    const file = new File(['%PDF-1.4'], 'slides.pdf', {
      type: 'application/pdf',
    });
    Object.defineProperty(input, 'files', {
      value: [file],
      configurable: true,
    });
    fireEvent.change(input);

    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: 'Remove file',
          description: 'slides.pdf',
        })
      ).toBeInTheDocument();
    });

    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Summarize this' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    await waitFor(() => {
      expect(mockPostMultipart).toHaveBeenCalledWith(
        '/api/chat/message',
        expect.any(FormData)
      );
    });
  });

  it('never renders a monthly message counter', async () => {
    renderChatPage();

    await waitFor(() => {
      expect(
        screen.getByRole('textbox', { name: 'Message input' })
      ).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/message(s)? left this month/)
    ).not.toBeInTheDocument();
  });
});

describe('ChatPage — query-param handling', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  it('pre-fills input with filename from query param when from=upload', async () => {
    renderChatPage('/chat?from=upload&filename=Biology.epub');
    await waitFor(() => {
      const textarea = screen.getByRole('textbox', {
        name: 'Message input',
      }) as HTMLTextAreaElement;
      expect(textarea.value).toBe(
        'I tried to convert Biology.epub and got stuck. What can I do?'
      );
    });
  });

  it('falls back to "this file" when filename param is absent', async () => {
    renderChatPage('/chat?from=upload');
    await waitFor(() => {
      const textarea = screen.getByRole('textbox', {
        name: 'Message input',
      }) as HTMLTextAreaElement;
      expect(textarea.value).toBe(
        'I tried to convert this file and got stuck. What can I do?'
      );
    });
  });

  it('does not render starter chips', () => {
    renderChatPage('/chat');
    expect(
      screen.queryByText('Make cards from a topic')
    ).not.toBeInTheDocument();
  });

  it('renders the upload empty-state heading when from=upload', () => {
    renderChatPage('/chat?from=upload');
    expect(
      screen.getByRole('heading', {
        name: 'What would you like to do with this file?',
      })
    ).toBeInTheDocument();
  });

  it('clears the upload context for a new chat', () => {
    renderChatPage('/chat?from=upload&filename=Biology.epub');
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.getByRole('textbox', { name: 'Message input' })).toHaveValue(
      ''
    );
    expect(
      screen.getByRole('heading', { name: 'What are you studying?' })
    ).toBeInTheDocument();
  });
});

describe('ChatPage — mobile conversation drawer', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockGet.mockResolvedValue({ used: 0, limit: 20 });
  });

  function getPastChats() {
    return screen.getByText('Past chats', { selector: 'button' });
  }

  function queryDrawerScrim() {
    return screen.queryByLabelText('Close conversations', {
      selector: 'button',
    });
  }

  it('exposes Past chats and New chat in the mobile bar', () => {
    renderChatPage();
    const mobileBar = getPastChats().parentElement as HTMLElement;
    expect(
      within(mobileBar).getByText('New chat', { selector: 'button' })
    ).toBeInTheDocument();
  });

  it('hides the mobile bar at desktop width, leaving the sidebar New chat', () => {
    renderChatPage();
    const mobileBar = getPastChats().parentElement as HTMLElement;
    expect(getPastChats()).not.toBeVisible();
    expect(
      within(mobileBar).getByText('New chat', { selector: 'button' })
    ).not.toBeVisible();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeVisible();
  });

  it('opens the conversation drawer when Past chats is tapped', () => {
    renderChatPage();
    expect(queryDrawerScrim()).not.toBeInTheDocument();
    fireEvent.click(getPastChats());
    expect(getPastChats()).toHaveAttribute('aria-expanded', 'true');
    expect(queryDrawerScrim()).toBeInTheDocument();
  });

  it('closes the drawer when the scrim is tapped', () => {
    renderChatPage();
    const opener = getPastChats();
    // jsdom uses the desktop breakpoint and cannot focus a hidden button.
    opener.parentElement!.style.display = 'flex';
    expect(opener).toBeVisible();
    fireEvent.click(opener);
    const drawer = screen.getByRole('dialog', { name: 'Conversations' });
    expect(
      within(drawer).getByRole('button', { name: 'New chat' })
    ).toHaveFocus();
    const scrim = screen.getByLabelText('Close conversations', {
      selector: 'button',
    });
    scrim.style.display = 'block';
    fireEvent.click(scrim);
    expect(queryDrawerScrim()).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(opener).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes the drawer after selecting a conversation', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === '/api/chat/conversations') {
        return Promise.resolve({
          conversations: [
            {
              id: 7,
              title: 'Krebs cycle',
              updatedAt: '2026-06-10T00:00:00.000Z',
            },
          ],
        });
      }
      if (url === '/api/chat/conversations/7') {
        return Promise.resolve({
          id: 7,
          title: 'Krebs cycle',
          draft: null,
          templateSlug: null,
          createdAt: '2026-06-10T00:00:00.000Z',
          updatedAt: '2026-06-10T00:00:00.000Z',
          messages: [],
        });
      }
      return Promise.resolve({ used: 0, limit: 20 });
    });

    renderChatPage();
    await waitFor(() => {
      expect(screen.getByText('Krebs cycle')).toBeInTheDocument();
    });

    fireEvent.click(getPastChats());
    expect(queryDrawerScrim()).toBeInTheDocument();

    fireEvent.click(screen.getByText('Krebs cycle'));

    await waitFor(() => {
      expect(queryDrawerScrim()).not.toBeInTheDocument();
    });
  });
});

describe('ChatPage — delete all conversations', () => {
  function mockConversationsList() {
    mockGet.mockImplementation((url: string) => {
      if (url === '/api/chat/conversations') {
        return Promise.resolve({
          conversations: [
            { id: 1, title: 'Alpha', updatedAt: '2026-06-10T00:00:00.000Z' },
            { id: 2, title: 'Beta', updatedAt: '2026-06-09T00:00:00.000Z' },
          ],
        });
      }
      return Promise.resolve({ used: 0, limit: 20 });
    });
  }

  beforeEach(() => {
    mockDel.mockReset();
    mockTrack.mockReset();
    mockConversationsList();
  });

  it('clears the list, calls the collection endpoint, and tracks', async () => {
    mockDel.mockResolvedValue({ ok: true, status: 204 });
    renderChatPage();
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByText('Delete all chats'));
    const dialogButtons = screen.getAllByText('Delete all chats');
    fireEvent.click(dialogButtons[dialogButtons.length - 1]);

    await waitFor(() =>
      expect(mockDel).toHaveBeenCalledWith('/api/chat/conversations', {
        redirect: false,
      })
    );
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument();
    expect(screen.queryByText('Beta')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(mockTrack).toHaveBeenCalledWith('chat_all_conversations_deleted', {
        count: 2,
      })
    );
  });

  it('restores the list and shows the error when the request fails', async () => {
    mockDel.mockResolvedValue({ ok: false, status: 500 });
    renderChatPage();
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByText('Delete all chats'));
    const dialogButtons = screen.getAllByText('Delete all chats');
    fireEvent.click(dialogButtons[dialogButtons.length - 1]);

    await screen.findByText("Couldn't delete your chats. Try again.");
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(mockTrack).not.toHaveBeenCalled();
  });
});

describe('ChatPage — conversation selection', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function detail(id: number, title: string, text: string) {
    return {
      id,
      title,
      draft: null,
      templateSlug: null,
      createdAt: '2026-06-10T00:00:00.000Z',
      updatedAt: '2026-06-10T00:00:00.000Z',
      messages: [
        {
          id: id * 10,
          role: 'user',
          content: text,
          createdAt: '2026-06-10T00:00:00.000Z',
        },
      ],
    };
  }

  function mockConversations(
    details: Record<string, () => Promise<unknown>>
  ): void {
    mockGet.mockImplementation((url: string) => {
      if (url === '/api/chat/conversations') {
        return Promise.resolve({
          conversations: [
            { id: 1, title: 'Alpha', updatedAt: '2026-06-10T00:00:00.000Z' },
            { id: 2, title: 'Beta', updatedAt: '2026-06-09T00:00:00.000Z' },
          ],
        });
      }
      const load = details[url];
      if (load != null) return load();
      return Promise.resolve({ used: 0, limit: 20 });
    });
  }

  function rowFor(title: string): HTMLElement {
    const sidebar = screen.getByRole('complementary', { hidden: true });
    return within(sidebar).getByText(title).closest('li') as HTMLElement;
  }

  beforeEach(() => {
    mockPost.mockReset();
  });

  it('ignores a late response for an earlier selection', async () => {
    const alpha = deferred<unknown>();
    const beta = deferred<unknown>();
    mockConversations({
      '/api/chat/conversations/1': () => alpha.promise,
      '/api/chat/conversations/2': () => beta.promise,
    });
    renderChatPage();
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.click(screen.getByText('Beta'));
    beta.resolve(detail(2, 'Beta', 'Beta question'));
    await screen.findByText('Beta question');
    alpha.resolve(detail(1, 'Alpha', 'Alpha question'));
    await alpha.promise;
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.getByText('Beta question')).toBeInTheDocument();
    expect(screen.queryByText('Alpha question')).not.toBeInTheDocument();
    expect(rowFor('Beta').className).toMatch(/itemActive/);
    expect(rowFor('Alpha').className).not.toMatch(/itemActive/);

    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Reply', conversationId: 2 } },
      ])
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Next' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalled());
    expect(mockPost.mock.calls[0][1]).toMatchObject({ conversationId: 2 });
  });

  it('lets the user retry a failed history request without leaving the page', async () => {
    mockGet.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      conversations: [{ id: 1, title: 'Alpha', updatedAt: '2026-06-10' }],
    });
    renderChatPage();
    const sidebar = screen.getByRole('complementary');
    fireEvent.click(
      await within(sidebar).findByRole('button', { name: 'Retry' })
    );
    expect(await within(sidebar).findByText('Alpha')).toBeInTheDocument();
    expect(within(sidebar).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps a deleted chat out of a late history retry while loading the other chats', async () => {
    const history = deferred<unknown>();
    mockGet
      .mockRejectedValueOnce(new Error('offline'))
      .mockReturnValueOnce(history.promise);
    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Reply', conversationId: 1 } },
      ])
    );
    mockDel.mockResolvedValueOnce({ ok: true });
    renderChatPage();
    const sidebar = within(screen.getByRole('complementary'));
    await sidebar.findByRole('button', { name: 'Retry' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Alpha' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await sidebar.findByText('Alpha');
    fireEvent.click(sidebar.getByRole('button', { name: 'Retry' }));
    expect(sidebar.getByText('Loading')).toBeInTheDocument();
    fireEvent.click(
      sidebar.getByRole('button', {
        name: 'Conversation actions',
        description: 'Alpha',
      })
    );
    fireEvent.click(sidebar.getByRole('menuitem', { name: 'Delete' }));
    expect(mockDel).toHaveBeenCalledWith('/api/chat/conversations/1', {
      redirect: false,
    });
    expect(sidebar.queryByText('Alpha')).not.toBeInTheDocument();

    history.resolve({
      conversations: [
        { id: 1, title: 'Alpha', updatedAt: '2026-06-10' },
        { id: 2, title: 'Beta', updatedAt: '2026-06-09' },
      ],
    });
    expect(await sidebar.findByText('Beta')).toBeInTheDocument();
    expect(sidebar.queryByText('Alpha')).not.toBeInTheDocument();
  });

  it('retries the requested chat without losing the draft on failure', async () => {
    const first = deferred<unknown>();
    const load = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(detail(1, 'Alpha', 'Alpha question'));
    mockConversations({ '/api/chat/conversations/1': load });
    renderChatPage();
    const input = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(input, { target: { value: 'Unsent question' } });
    fireEvent.click(await screen.findByText('Alpha'));
    expect(screen.getByText('Loading')).toBeInTheDocument();
    first.reject(new Error('offline'));
    const alert = await screen.findByRole('alert');
    expect(input).toHaveValue('Unsent question');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Alpha question')).toBeInTheDocument();
  });

  it('lists a late first reply without switching away from the selected chat', async () => {
    const reply = deferred<unknown>();
    mockPost.mockReturnValueOnce(reply.promise);
    mockConversations({
      '/api/chat/conversations/2': () =>
        Promise.resolve(detail(2, 'Beta', 'Beta question')),
    });
    renderChatPage();
    await screen.findByText('Beta');
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Other topic' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    fireEvent.click(screen.getByText('Beta'));
    await screen.findByText('Beta question');
    reply.resolve(
      makeSseResponse([
        { event: 'done', data: { content: 'Late reply', conversationId: 3 } },
      ])
    );
    await screen.findByText('Other topic');
    expect(
      within(rowFor('Beta')).getByRole('button', { current: true })
    ).toBeInTheDocument();
    expect(screen.getByText('Beta question')).toBeInTheDocument();
  });

  it('rolls back only the failed rename when another chat has been deleted', async () => {
    const rename = deferred<Response>();
    vi.mocked(patch).mockReturnValueOnce(rename.promise);
    mockDel.mockResolvedValueOnce({ ok: true });
    mockConversations({});
    renderChatPage();
    await screen.findByText('Alpha');
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Conversation actions',
        description: 'Alpha',
      })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Conversation title' });
    fireEvent.change(input, { target: { value: 'Updated' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Conversation actions',
        description: 'Beta',
      })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    rename.reject(new Error('offline'));
    expect(await screen.findByText('Alpha')).toBeInTheDocument();
    expect(screen.queryByText('Beta')).not.toBeInTheDocument();
  });

  it('marks a file that was part of a saved question', async () => {
    const chat = detail(1, 'Alpha', 'Review my notes');
    mockConversations({
      '/api/chat/conversations/1': () =>
        Promise.resolve({
          ...chat,
          messages: [{ ...chat.messages[0], hadAttachments: true }],
        }),
    });
    renderChatPage();
    fireEvent.click(await screen.findByText('Alpha'));
    expect(await screen.findByText('File attached')).toBeInTheDocument();
  });

  it.each([
    { deckName: undefined, expected: 'Renamed chat' },
    { deckName: 'Saved deck', expected: 'Saved deck' },
  ])(
    'suggests $expected for a reloaded deck after a rename',
    async ({ deckName, expected }) => {
      const chat = detail(1, 'Alpha', 'Make cards');
      mockConversations({
        '/api/chat/conversations/1': () =>
          Promise.resolve({
            ...chat,
            messages: [
              ...chat.messages,
              {
                role: 'assistant',
                content: 'Cards',
                deckName,
                cards: [{ front: 'Question', back: 'Answer' }],
              },
            ],
          }),
      });
      vi.mocked(patch).mockResolvedValueOnce(
        new Response(null, { status: 204 })
      );
      renderChatPage();
      fireEvent.click(await screen.findByText('Alpha'));
      await screen.findByText('Question');
      fireEvent.click(
        screen.getByRole('button', {
          name: 'Conversation actions',
          description: 'Alpha',
        })
      );
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
      const input = screen.getByRole('textbox', { name: 'Conversation title' });
      fireEvent.change(input, { target: { value: 'Renamed chat' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.click(screen.getByRole('button', { name: 'Download deck' }));
      expect(screen.getByRole('textbox', { name: 'Deck name' })).toHaveValue(
        expected
      );
    }
  );

  it('keeps a new chat when an earlier selection returns late', async () => {
    const alpha = deferred<unknown>();
    mockConversations({ '/api/chat/conversations/1': () => alpha.promise });
    renderChatPage();
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.click(screen.getAllByText('New chat')[0]);
    alpha.resolve(detail(1, 'Alpha', 'Alpha question'));
    await alpha.promise;
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.queryByText('Alpha question')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'What are you studying?' })
    ).toBeInTheDocument();
    expect(rowFor('Alpha').className).not.toMatch(/itemActive/);
  });

  it('lets the user retry a selection that failed to load', async () => {
    let attempts = 0;
    mockConversations({
      '/api/chat/conversations/1': () => {
        attempts++;
        return attempts === 1
          ? Promise.reject(new Error('offline'))
          : Promise.resolve(detail(1, 'Alpha', 'Alpha question'));
      },
    });
    renderChatPage();
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByText('Alpha'));
    await waitFor(() => expect(attempts).toBe(1));
    await waitFor(() =>
      expect(rowFor('Alpha').className).not.toMatch(/itemActive/)
    );

    fireEvent.click(screen.getByText('Alpha'));
    await screen.findByText('Alpha question');
    expect(attempts).toBe(2);
    expect(rowFor('Alpha').className).toMatch(/itemActive/);
  });

  it('stays on the open chat when it is clicked again while another loads', async () => {
    const alpha = deferred<unknown>();
    mockConversations({
      '/api/chat/conversations/1': () => alpha.promise,
      '/api/chat/conversations/2': () =>
        Promise.resolve(detail(2, 'Beta', 'Beta question')),
    });
    renderChatPage();
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByText('Beta'));
    await screen.findByText('Beta question');

    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.click(within(rowFor('Beta')).getByText('Beta'));
    alpha.resolve(detail(1, 'Alpha', 'Alpha question'));
    await alpha.promise;
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.getByText('Beta question')).toBeInTheDocument();
    expect(screen.queryByText('Alpha question')).not.toBeInTheDocument();
    expect(rowFor('Beta').className).toMatch(/itemActive/);
  });

  it('drops a pending load for a conversation the user deleted', async () => {
    const alpha = deferred<unknown>();
    mockConversations({ '/api/chat/conversations/1': () => alpha.promise });
    mockDel.mockResolvedValueOnce({ ok: true });
    renderChatPage();
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Conversation actions',
        description: 'Alpha',
      })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    alpha.resolve(detail(1, 'Alpha', 'Alpha question'));
    await alpha.promise;
    await new Promise((r) => setTimeout(r, 0));

    expect(mockDel).toHaveBeenCalledWith('/api/chat/conversations/1', {
      redirect: false,
    });
    expect(screen.queryByText('Alpha question')).not.toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'What are you studying?' })
    ).toBeInTheDocument();
  });

  it('opens the pending chat when the open chat is deleted while it loads', async () => {
    const alpha = deferred<unknown>();
    mockConversations({
      '/api/chat/conversations/1': () => alpha.promise,
      '/api/chat/conversations/2': () =>
        Promise.resolve(detail(2, 'Beta', 'Beta question')),
    });
    mockDel.mockResolvedValueOnce({ ok: true });
    renderChatPage();
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByText('Beta'));
    await screen.findByText('Beta question');

    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Conversation actions',
        description: 'Beta',
      })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    alpha.resolve(detail(1, 'Alpha', 'Alpha question'));

    await screen.findByText('Alpha question');
    expect(screen.queryByText('Beta question')).not.toBeInTheDocument();
    expect(rowFor('Alpha').className).toMatch(/itemActive/);
  });

  it('keeps the new chat the user sent in when a pending load lands', async () => {
    const alpha = deferred<unknown>();
    mockConversations({
      '/api/chat/conversations/1': () => alpha.promise,
      '/api/chat/conversations/2': () =>
        Promise.resolve(detail(2, 'Beta', 'Beta question')),
    });
    mockDel.mockResolvedValueOnce({ ok: true });
    mockPost.mockReturnValueOnce(new Promise(() => {}));
    renderChatPage();
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByText('Beta'));
    await screen.findByText('Beta question');

    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Conversation actions',
        description: 'Beta',
      })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Fresh question' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Fresh question');
    alpha.resolve(detail(1, 'Alpha', 'Alpha question'));
    await alpha.promise;
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.getByText('Fresh question')).toBeInTheDocument();
    expect(screen.queryByText('Alpha question')).not.toBeInTheDocument();
  });

  it('stays on the open chat the user sent in while another loads', async () => {
    const alpha = deferred<unknown>();
    mockConversations({
      '/api/chat/conversations/1': () => alpha.promise,
      '/api/chat/conversations/2': () =>
        Promise.resolve(detail(2, 'Beta', 'Beta question')),
    });
    mockPost.mockReturnValueOnce(new Promise(() => {}));
    renderChatPage();
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByText('Beta'));
    await screen.findByText('Beta question');

    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Beta follow-up' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Beta follow-up');
    alpha.resolve(detail(1, 'Alpha', 'Alpha question'));
    await alpha.promise;
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.getByText('Beta question')).toBeInTheDocument();
    expect(screen.queryByText('Alpha question')).not.toBeInTheDocument();
    expect(rowFor('Beta').className).toMatch(/itemActive/);
  });

  it('keeps a pending load when a different conversation is deleted', async () => {
    const alpha = deferred<unknown>();
    mockConversations({ '/api/chat/conversations/1': () => alpha.promise });
    mockDel.mockResolvedValueOnce({ ok: true });
    renderChatPage();
    await screen.findByText('Alpha');

    fireEvent.click(screen.getByText('Alpha'));
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Conversation actions',
        description: 'Beta',
      })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    alpha.resolve(detail(1, 'Alpha', 'Alpha question'));

    await screen.findByText('Alpha question');
    expect(rowFor('Alpha').className).toMatch(/itemActive/);
  });

  it('keeps the existing title after a follow-up reply', async () => {
    mockConversations({
      '/api/chat/conversations/1': () =>
        Promise.resolve(detail(1, 'Alpha', 'Alpha question')),
    });
    renderChatPage();
    await screen.findByText('Alpha');
    fireEvent.click(screen.getByText('Alpha'));
    await screen.findByText('Alpha question');

    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Reply', conversationId: 1 } },
      ])
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Give me three more' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Reply');

    expect(rowFor('Alpha')).toBeInTheDocument();
    const sidebar = screen.getByRole('complementary', { hidden: true });
    expect(
      within(sidebar).queryByText('Give me three more')
    ).not.toBeInTheDocument();
  });

  it('titles a new chat from its first prompt', async () => {
    mockConversations({});
    renderChatPage();
    await screen.findByText('Alpha');

    mockPost.mockResolvedValueOnce(
      makeSseResponse([
        { event: 'done', data: { content: 'Reply', conversationId: 3 } },
      ])
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'Krebs cycle basics' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByText('Reply');

    expect(rowFor('Krebs cycle basics').className).toMatch(/itemActive/);
  });
});
