import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiSessionProvider,
  noteSessionAiProvider,
  resetSessionAiProviderForTests,
} from '../../lib/data_layer/aiConsent';
import { resetLastDeckStoreForTests } from '../../lib/upload/lastDeck';
import { resetPendingUploadStoreForTests } from '../../lib/upload/pendingUpload';
import copy from './copy/ai-flashcard-generator';
import LandingPage from './LandingPage';

vi.mock('../UploadPage/components/UploadForm/helpers/sendUpload');
vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const signedOut = {
  user: {},
  locals: { owner: 0, patreon: false, subscriber: false },
  features: {},
  aiProviders: null,
};

const signedInWithOpenAi = {
  user: { id: 7 },
  locals: { owner: 7, patreon: false, subscriber: false },
  features: {},
  aiProviders: { offered: ['anthropic', 'openai'], chosen: 'openai' },
};

describe('LandingPage while the session changes and AI was turned on for OpenAI', () => {
  let uploads: FormData[];
  let client: QueryClient;
  let readLocals: () => Promise<Response>;

  beforeEach(() => {
    uploads = [];
    localStorage.clear();
    localStorage.setItem('claude-ai-flashcards', 'true');
    localStorage.setItem('claude-ai-flashcards-provider', 'openai');
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    resetSessionAiProviderForTests();
    resetLastDeckStoreForTests();
    resetPendingUploadStoreForTests();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/users/debug/locals')) {
          return readLocals();
        }
        if (url === '/api/upload/file') {
          uploads.push(init?.body as FormData);
          return json({ message: 'Bad request' }, 400);
        }
        return json({}, 404);
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    resetSessionAiProviderForTests();
  });

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  const openPage = () => {
    const { container } = render(
      <HelmetProvider>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/ai-flashcard-generator']}>
            <LandingPage copy={copy} setErrorMessage={vi.fn()} />
          </MemoryRouter>
        </QueryClientProvider>
      </HelmetProvider>
    );
    return container;
  };

  const upload = async (container: HTMLElement) => {
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'notes.md')],
      configurable: true,
    });
    input.removeAttribute('required');
    await act(async () => {
      input
        .closest('form')!
        .dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true })
        );
    });
    await waitFor(() => expect(uploads).toHaveLength(1));
    return {
      ai: uploads[0].getAll('claude-ai-flashcards'),
      company: uploads[0].getAll('ai-provider'),
    };
  };

  it('sends the file without AI when an OpenAI session ends while the page is open', async () => {
    readLocals = async () => json(signedInWithOpenAi);
    noteSessionAiProvider('openai');
    const container = openPage();
    await settle();
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('true');

    readLocals = async () => json(signedOut);
    await act(() => client.refetchQueries({ queryKey: ['userLocals'] }));
    await waitFor(() => expect(aiSessionProvider()).toBe('anthropic'));
    await settle();

    expect(await upload(container)).toEqual({
      ai: ['false'],
      company: ['anthropic'],
    });
  });

  it('sends the file without AI when it is sent before the session answers', async () => {
    readLocals = () => new Promise(() => {});
    const container = openPage();
    await settle();

    expect(await upload(container)).toEqual({
      ai: ['false'],
      company: ['anthropic'],
    });
  });
});
