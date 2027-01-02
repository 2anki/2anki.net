import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  noteSessionAiProvider,
  resetSessionAiProviderForTests,
} from '../../../../lib/data_layer/aiConsent';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import UploadForm from './UploadForm';

vi.mock('./helpers/sendUpload');
vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('UploadForm for an account offered one AI company', () => {
  let aiProviders: { offered: string[]; chosen: null } | null;
  let uploads: FormData[];

  beforeEach(() => {
    aiProviders = { offered: ['anthropic'], chosen: null };
    uploads = [];
    localStorage.clear();
    localStorage.setItem('claude-ai-flashcards', 'false');
    resetSessionAiProviderForTests();
    resetLastDeckStoreForTests();
    resetPendingUploadStoreForTests();
    noteSessionAiProvider('anthropic');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/users/debug/locals')) {
          return json({
            user: { id: 7, email: 'learner@example.com' },
            locals: {
              owner: 7,
              patreon: false,
              subscriber: true,
              passKind: '120d',
              planSource: null,
            },
            features: {},
            aiProviders,
          });
        }
        if (url === '/api/upload/file') {
          uploads.push(init?.body as FormData);
          return json(
            { code: 'choose_pdf_mode', reason: 'no_text', page_count: 14 },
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

  const submitScannedPdf = async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { container } = render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <UploadForm setErrorMessage={vi.fn()} aiOn={false} />
        </QueryClientProvider>
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(client.getQueryData(['userLocals'])).toMatchObject({
        user: { id: 7 },
        aiProviders: { offered: ['anthropic'] },
      })
    );
    const input = container.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], 'scan.pdf')],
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

  const aiFlagsSent = () =>
    uploads.map((body) => body.getAll('claude-ai-flashcards'));

  it('sends nothing for an AI pick when the account comes back without its AI companies', async () => {
    await submitScannedPdf();
    const pick = await screen.findByRole('button', {
      name: 'Make cards with AI',
    });
    aiProviders = null;
    fireEvent.click(pick);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't confirm which account you're signed in to, so nothing was sent. Check your connection and try again."
    );
    expect(aiFlagsSent()).toEqual([['false']]);
  });

  it('sends an AI pick with AI when the account still names its one AI company', async () => {
    await submitScannedPdf();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Make cards with AI' })
    );

    await waitFor(() => expect(aiFlagsSent()).toEqual([['false'], ['true']]));
  });
});
