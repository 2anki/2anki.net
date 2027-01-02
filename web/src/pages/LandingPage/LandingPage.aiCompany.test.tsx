import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiSessionProvider,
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

describe('LandingPage for a signed-out visitor with an AI setting saved earlier', () => {
  let uploads: FormData[];

  beforeEach(() => {
    uploads = [];
    localStorage.clear();
    resetSessionAiProviderForTests();
    resetLastDeckStoreForTests();
    resetPendingUploadStoreForTests();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/users/debug/locals')) {
          return json({
            user: {},
            locals: { owner: 0, patreon: false, subscriber: false },
            features: {},
            aiProviders: null,
          });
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

  const openPage = async () => {
    const { container } = render(
      <HelmetProvider>
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <MemoryRouter initialEntries={['/ai-flashcard-generator']}>
            <LandingPage copy={copy} setErrorMessage={vi.fn()} />
          </MemoryRouter>
        </QueryClientProvider>
      </HelmetProvider>
    );
    await waitFor(() => expect(aiSessionProvider()).toBe('anthropic'));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    return container;
  };

  const aiBox = () => screen.getByRole('checkbox');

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

  it('unticks the AI box and sends the file without AI when AI was turned on for OpenAI', async () => {
    localStorage.setItem('claude-ai-flashcards', 'true');
    localStorage.setItem('claude-ai-flashcards-provider', 'openai');
    const container = await openPage();

    expect(aiBox()).not.toBeChecked();
    expect(await upload(container)).toEqual({
      ai: ['false'],
      company: ['anthropic'],
    });
  });

  it('keeps the AI box ticked and sends the file with AI when AI was turned on for Anthropic', async () => {
    localStorage.setItem('claude-ai-flashcards', 'true');
    localStorage.setItem('claude-ai-flashcards-provider', 'anthropic');
    const container = await openPage();

    expect(aiBox()).toBeChecked();
    expect(await upload(container)).toEqual({
      ai: ['true'],
      company: ['anthropic'],
    });
  });

  it('sends the file with AI once the visitor ticks the box after an OpenAI setting was turned off', async () => {
    localStorage.setItem('claude-ai-flashcards', 'true');
    localStorage.setItem('claude-ai-flashcards-provider', 'openai');
    const container = await openPage();
    fireEvent.click(aiBox());

    expect(aiBox()).toBeChecked();
    expect(await upload(container)).toEqual({
      ai: ['true'],
      company: ['anthropic'],
    });
  });
});
