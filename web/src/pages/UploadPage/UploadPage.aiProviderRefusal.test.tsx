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
import { resetSessionAiProviderForTests } from '../../lib/data_layer/aiConsent';
import { resetLastDeckStoreForTests } from '../../lib/upload/lastDeck';
import { resetPendingUploadStoreForTests } from '../../lib/upload/pendingUpload';
import { UploadPage } from './UploadPage';

vi.mock('./components/UploadForm/helpers/sendUpload');
vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('UploadPage after the server refuses an upload because the AI company changed', () => {
  let chosenOnServer: string | null;
  let uploads: FormData[];

  beforeEach(() => {
    chosenOnServer = null;
    uploads = [];
    localStorage.clear();
    localStorage.setItem('claude-ai-flashcards', 'true');
    resetSessionAiProviderForTests();
    resetLastDeckStoreForTests();
    resetPendingUploadStoreForTests();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/users/debug/locals')) {
          return json({
            user: { id: 42, email: 'learner@example.com' },
            locals: { owner: 42, patreon: true, subscriber: false },
            features: {},
            aiProviders: {
              offered: ['anthropic', 'openai'],
              chosen: chosenOnServer,
            },
          });
        }
        if (url === '/api/upload/file') {
          uploads.push(init?.body as FormData);
          chosenOnServer = 'openai';
          return json(
            { code: 'ai_provider_changed', message: 'Upload it again.' },
            409
          );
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

  const renderPage = () =>
    render(
      <HelmetProvider>
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <MemoryRouter initialEntries={['/upload']}>
            <UploadPage setErrorMessage={vi.fn()} />
          </MemoryRouter>
        </QueryClientProvider>
      </HelmetProvider>
    );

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
  };

  const sent = (index: number) => ({
    ai: uploads[index].getAll('claude-ai-flashcards'),
    company: uploads[index].getAll('ai-provider'),
  });

  it('names the new company and sends it a file with AI only once the person turns AI on', async () => {
    const { container } = renderPage();
    await screen.findByRole('button', { name: /^change/i });
    expect(
      screen.getByText("Your file goes to Anthropic's API to write the cards.")
    ).toBeInTheDocument();
    await upload(container);
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(sent(0)).toEqual({ ai: ['true'], company: ['anthropic'] });

    expect(
      await screen.findByText('OpenAI writes your AI cards.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/goes to Anthropic's API/)).toBeNull();
    await upload(container);
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(sent(1)).toEqual({ ai: ['false'], company: ['openai'] });

    fireEvent.click(screen.getByRole('button', { name: /turn ai on/i }));
    await screen.findByText(
      "Your file goes to OpenAI's API to write the cards."
    );
    await upload(container);
    await waitFor(() => expect(uploads).toHaveLength(3));
    expect(sent(2)).toEqual({ ai: ['true'], company: ['openai'] });
  });
});
