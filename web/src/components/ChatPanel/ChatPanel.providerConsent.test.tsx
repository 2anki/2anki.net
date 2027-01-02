import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChatPanel from './ChatPanel';

window.HTMLElement.prototype.scrollIntoView = vi.fn();

interface Account {
  subscriber: boolean;
  chosen: string | null;
  consentAt: string | null;
  consentProvider: string | null;
}

interface SentRequest {
  method: string;
  path: string;
  body: unknown;
}

const TYPED = 'Explain osmosis';

let account: Account;
let sent: SentRequest[];
let sessionReadsHeld: boolean;

function sessionBody() {
  return {
    locals: {
      owner: 1,
      patreon: false,
      subscriber: account.subscriber,
      subscriptionInfo: {
        active: account.subscriber,
        email: '',
        linked_email: '',
      },
    },
    linked_email: '',
    user: {
      id: 1,
      name: 'Test User',
      email: 'test@example.com',
      patreon: false,
      chat_consent_at: account.consentAt,
      chat_consent_provider: account.consentProvider,
    },
    aiProviders: { offered: ['anthropic', 'openai'], chosen: account.chosen },
  };
}

function sse(event: string, data: unknown): Response {
  return new Response(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function answerChat(): Response {
  const covered =
    account.consentAt != null &&
    (account.consentProvider ?? 'anthropic') ===
      (account.chosen ?? 'anthropic');
  return covered
    ? sse('done', { content: 'Water moves.', conversationId: 7 })
    : sse('error', { type: 'consent_required' });
}

async function fakeServer(
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  const method = init.method ?? 'GET';
  const path = new URL(url, 'http://localhost').pathname;
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
  sent.push({ method, path, body });

  if (path.endsWith('/users/debug/locals')) {
    if (sessionReadsHeld) return new Promise(() => {});
    return Response.json(sessionBody());
  }
  if (path.endsWith('/users/ai-provider')) {
    account.chosen = body.provider;
    return Response.json({});
  }
  if (path === '/api/chat/consent') {
    account.consentAt = '2027-01-02T00:00:00.000Z';
    account.consentProvider = body.provider;
    return new Response(null, { status: 204 });
  }
  if (path === '/api/chat/message') return answerChat();
  return Response.json({});
}

const requestsTo = (path: string) => sent.filter((r) => r.path === path);
const chatRequests = () => requestsTo('/api/chat/message');
const consentQuestion = () =>
  screen.queryByRole('heading', { name: /^Chat sends your messages to/ });
const consentQuestionNaming = (company: string) =>
  screen.findByRole('heading', {
    name: `Chat sends your messages to ${company}`,
  });
const providerButton = () =>
  screen.findByRole('button', { name: /AI provider/ });
const messageBox = () => screen.getByRole('textbox', { name: 'Message input' });
const typeMessage = () =>
  fireEvent.change(messageBox(), { target: { value: TYPED } });
const send = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

function renderChat() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ChatPanel />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

async function pick(company: RegExp) {
  const button = await providerButton();
  if (button.getAttribute('aria-expanded') !== 'true') fireEvent.click(button);
  fireEvent.click(screen.getByRole('radio', { name: company }));
}

async function agree() {
  fireEvent.click(screen.getByRole('button', { name: 'Start chatting' }));
  await waitFor(() => expect(consentQuestion()).toBeNull());
}

beforeEach(() => {
  account = {
    subscriber: true,
    chosen: null,
    consentAt: '2026-01-01T00:00:00.000Z',
    consentProvider: 'anthropic',
  };
  sent = [];
  sessionReadsHeld = false;
  vi.stubGlobal('fetch', vi.fn(fakeServer));
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('chat consent after a switch in the chat picker', () => {
  it('asks for the new company before the session is read again', async () => {
    renderChat();
    await providerButton();
    expect(consentQuestion()).toBeNull();
    sessionReadsHeld = true;

    await pick(/OpenAI/);

    expect(await consentQuestionNaming('OpenAI')).toBeInTheDocument();
  });

  it('keeps the typed message and sends it only after the new company is agreed to', async () => {
    renderChat();
    await providerButton();
    typeMessage();

    await pick(/OpenAI/);
    await consentQuestionNaming('OpenAI');
    expect(messageBox()).toHaveValue(TYPED);
    expect(chatRequests()).toHaveLength(0);

    await agree();
    expect(requestsTo('/api/chat/consent').map((r) => r.body)).toEqual([
      { provider: 'openai' },
    ]);
    expect(messageBox()).toHaveValue(TYPED);

    send();
    expect(await screen.findByText('Water moves.')).toBeInTheDocument();
    expect(chatRequests()).toHaveLength(1);
    expect(chatRequests()[0].body).toMatchObject({ content: TYPED });
  });

  it('asks again on send after Not now, with no chat request and the message kept', async () => {
    renderChat();
    await providerButton();
    typeMessage();
    await pick(/OpenAI/);
    await consentQuestionNaming('OpenAI');
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(consentQuestion()).toBeNull();

    send();

    expect(await consentQuestionNaming('OpenAI')).toBeInTheDocument();
    expect(chatRequests()).toHaveLength(0);
    expect(messageBox()).toHaveValue(TYPED);

    await agree();
    send();
    expect(await screen.findByText('Water moves.')).toBeInTheDocument();
    expect(chatRequests()).toHaveLength(1);
  });

  it('puts the message and its file back when the server refuses it after a switch in another tab', async () => {
    renderChat();
    await providerButton();
    typeMessage();
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: {
        files: [new File(['%PDF'], 'notes.pdf', { type: 'application/pdf' })],
      },
    });
    await screen.findByRole('button', { name: 'Remove file' });
    account.chosen = 'openai';

    send();

    expect(await consentQuestionNaming('OpenAI')).toBeInTheDocument();
    expect(messageBox()).toHaveValue(TYPED);
    expect(
      screen.getByRole('button', {
        name: 'Remove file',
        description: 'notes.pdf',
      })
    ).toBeInTheDocument();
    expect(screen.queryByText('Water moves.')).toBeNull();
  });

  it('asks nothing when switching back to the company already agreed to', async () => {
    renderChat();
    await providerButton();
    typeMessage();
    await pick(/OpenAI/);
    await consentQuestionNaming('OpenAI');
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));

    await pick(/Anthropic/);
    await waitFor(() => expect(account.chosen).toBe('anthropic'));
    await waitFor(async () =>
      expect(await providerButton()).toHaveTextContent('Anthropic')
    );
    send();

    expect(await screen.findByText('Water moves.')).toBeInTheDocument();
    expect(consentQuestion()).toBeNull();
    expect(requestsTo('/api/chat/consent')).toHaveLength(0);
  });

  it('asks again for the first company once the second one was agreed to, because one company is recorded', async () => {
    renderChat();
    await pick(/OpenAI/);
    await consentQuestionNaming('OpenAI');
    await agree();

    await pick(/Anthropic/);

    expect(await consentQuestionNaming('Anthropic')).toBeInTheDocument();
  });
});

describe('a free account in chat with two providers offered', () => {
  it.each([
    ['consent recorded', '2026-01-01T00:00:00.000Z'],
    ['no consent recorded', null],
  ])(
    'sees the plans panel and no provider button, message box or consent question (%s)',
    async (_label, consentAt) => {
      account.subscriber = false;
      account.consentAt = consentAt;
      renderChat();

      expect(
        await screen.findByTestId('chat-upgrade-panel')
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /AI provider/ })).toBeNull();
      expect(
        screen.queryByRole('textbox', { name: 'Message input' })
      ).toBeNull();
      expect(consentQuestion()).toBeNull();
    }
  );
});
