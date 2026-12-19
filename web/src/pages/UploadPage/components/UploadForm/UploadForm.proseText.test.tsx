import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../../lib/i18n';
import { useUserLocals } from '../../../../lib/hooks/useUserLocals';
import UploadForm from './UploadForm';
import { resetPendingUploadStoreForTests } from '../../../../lib/upload/pendingUpload';
import { resetLastDeckStoreForTests } from '../../../../lib/upload/lastDeck';

vi.mock('./helpers/sendUpload');

vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: vi.fn(() => ({
    startPassCheckout: vi.fn().mockResolvedValue({ status: 'error' }),
    getUploads: vi.fn().mockResolvedValue([]),
    getCheckoutPrices: vi.fn().mockResolvedValue(null),
  })),
}));

vi.mock('../../../../lib/hooks/useCardUsage', () => ({
  useCardUsage: vi.fn(() => null),
  CARD_USAGE_QUERY_KEY: ['cardUsage'],
}));

vi.mock('../../../../lib/hooks/usePassPrices', () => ({
  usePassPrices: () => ({ '24h': '$6', '7d': '$12', '120d': '$29' }),
}));

const mockUseUserLocals = vi.mocked(useUserLocals);

type Account = 'anon' | 'free' | 'paying';

function answerAs(account: Account, id = 7) {
  const data =
    account === 'anon'
      ? { user: { email_verified: false }, locals: {} }
      : {
          user: { id, email_verified: true },
          locals: { subscriber: account === 'paying' },
        };
  mockUseUserLocals.mockReturnValue({
    data,
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn().mockResolvedValue({ status: 'success', data }),
  } as unknown as ReturnType<typeof useUserLocals>);
}

function emptyResponse(emptyReason: string) {
  const body = {
    code: 'empty_export',
    message: 'No cards were found in this file.',
    filename: 'notes.txt',
    docsLink: '/documentation/help/common-problems',
    empty_reason: emptyReason,
  };
  return {
    redirected: false,
    status: 400,
    clone: () => ({ json: () => Promise.resolve(body) }),
    text: () => Promise.resolve(JSON.stringify(body)),
    headers: new Headers({ 'Content-Type': 'application/json' }),
  };
}

function renderForm(aiOn = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (on: boolean) => (
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <UploadForm setErrorMessage={vi.fn()} aiOn={on} />
      </QueryClientProvider>
    </MemoryRouter>
  );
  const result = render(tree(aiOn));
  return {
    ...result,
    renderAgain: (on = aiOn) => result.rerender(tree(on)),
  };
}

async function submitTxt(
  container: HTMLElement,
  names: string[] = ['notes.txt']
) {
  const fileInput = container.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  Object.defineProperty(fileInput, 'files', {
    value: names.map(
      (name) => new File(['just prose'], name, { type: 'text/plain' })
    ),
    configurable: true,
  });
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

async function pickDropboxTxt(container: HTMLElement) {
  const button = container.querySelector(
    'button[aria-label="Choose from Dropbox"]'
  ) as HTMLButtonElement;
  await act(async () => {
    button.click();
  });
}

function emptyBodyText(container: HTMLElement): string {
  return container.querySelector('[class*="emptyBody"]')?.textContent ?? '';
}

describe('a prose .txt with no card shape', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
    globalThis.localStorage.removeItem('claude-ai-flashcards');
    resetPendingUploadStoreForTests();
    resetLastDeckStoreForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('gives a paying user the Make cards with AI button under the copy', async () => {
    answerAs('paying');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
    );
    const { container } = renderForm();
    await submitTxt(container);
    expect(
      await screen.findByRole('button', { name: 'Make cards with AI' })
    ).toBeInTheDocument();
    expect(emptyBodyText(container)).toContain(
      'Choose Make cards with AI and Claude writes the cards from this file'
    );
  });

  it('names the button in the page language', async () => {
    await i18n.changeLanguage('de');
    answerAs('paying');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
    );
    const { container } = renderForm();
    await submitTxt(container);
    expect(
      await screen.findByRole('button', { name: 'Karten mit KI erstellen' })
    ).toBeInTheDocument();
    expect(emptyBodyText(container)).toContain(
      'Wähle Karten mit KI erstellen, dann'
    );
  });

  it.each<Account>(['anon', 'free'])(
    'sends a %s user to pricing instead of a button',
    async (account) => {
      answerAs(account);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
      );
      const { container } = renderForm();
      await submitTxt(container);
      const link = await screen.findByRole('link', {
        name: i18n.t('upload.form.aiRescueUpgrade'),
      });
      expect(link).toHaveAttribute('href', '/pricing/');
      expect(
        screen.queryByRole('button', { name: 'Make cards with AI' })
      ).toBeNull();
      expect(emptyBodyText(container)).toContain('No cards in this file');
      expect(emptyBodyText(container)).not.toContain('Make cards with AI');
      expect(emptyBodyText(container)).not.toContain(
        i18n.t('upload.form.aiRescueUpgrade')
      );
    }
  );

  it.each<Account>(['anon', 'free'])(
    'gives a %s user who picked notes.txt from Dropbox the upgrade link',
    async (account) => {
      answerAs(account);
      const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
      process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
      (window as unknown as { Dropbox?: unknown }).Dropbox = {
        choose: ({ success }: { success: (files: unknown[]) => void }) => {
          success([
            {
              id: 'id:2',
              name: 'notes.txt',
              bytes: 100,
              icon: 'page',
              isDir: false,
              link: 'https://dl.dropboxusercontent.com/x/notes.txt',
              linkType: 'direct',
            },
          ]);
        },
      };
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
      );
      try {
        const { container } = renderForm();
        await pickDropboxTxt(container);
        const link = await screen.findByRole('link', {
          name: i18n.t('upload.form.aiRescueUpgrade'),
        });
        expect(link).toHaveAttribute('href', '/pricing/');
        expect(emptyBodyText(container)).not.toContain('Make cards with AI');
      } finally {
        delete (window as unknown as { Dropbox?: unknown }).Dropbox;
        process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
      }
    }
  );

  it('does not name a button for a paying user whose file is on Dropbox', async () => {
    answerAs('paying');
    const previousKey = process.env.REACT_APP_DROPBOX_APP_KEY;
    process.env.REACT_APP_DROPBOX_APP_KEY = 'test-key';
    (window as unknown as { Dropbox?: unknown }).Dropbox = {
      choose: ({ success }: { success: (files: unknown[]) => void }) => {
        success([
          {
            id: 'id:2',
            name: 'notes.txt',
            bytes: 100,
            icon: 'page',
            isDir: false,
            link: 'https://dl.dropboxusercontent.com/x/notes.txt',
            linkType: 'direct',
          },
        ]);
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
    );
    try {
      const { container } = renderForm();
      await pickDropboxTxt(container);
      await waitFor(() =>
        expect(emptyBodyText(container)).toContain('No cards in this file')
      );
      expect(emptyBodyText(container)).not.toContain('Make cards with AI');
      expect(
        screen.queryByRole('button', { name: 'Make cards with AI' })
      ).toBeNull();
    } finally {
      delete (window as unknown as { Dropbox?: unknown }).Dropbox;
      process.env.REACT_APP_DROPBOX_APP_KEY = previousKey;
    }
  });

  it('falls back to the plain text-file copy once an AI resend made nothing', async () => {
    answerAs('paying');
    const fetchMock = vi.fn().mockResolvedValue(emptyResponse('no_toggles'));
    vi.stubGlobal('fetch', fetchMock);
    const { container } = renderForm();
    await submitTxt(container);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Make cards with AI' })
    );
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => {
      expect(emptyBodyText(container)).toContain('No cards in this file');
      expect(emptyBodyText(container)).not.toContain('Make cards with AI');
      expect(
        screen.queryByRole('button', { name: 'Make cards with AI' })
      ).toBeNull();
    });
  });

  it('keeps the plain text-file copy and no AI offer for another empty reason', async () => {
    answerAs('paying');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(emptyResponse('other')));
    const { container } = renderForm();
    await submitTxt(container);
    await waitFor(() =>
      expect(emptyBodyText(container)).toContain('question - answer')
    );
    expect(emptyBodyText(container)).not.toContain('Make cards with AI');
    expect(
      screen.queryByRole('button', { name: 'Make cards with AI' })
    ).toBeNull();
    expect(
      screen.queryByRole('link', {
        name: i18n.t('upload.form.aiRescueUpgrade'),
      })
    ).toBeNull();
  });

  async function expectPlainCopyAndNoOffer(container: HTMLElement) {
    await waitFor(() => expect(emptyBodyText(container)).toMatch(/^No cards/));
    expect(emptyBodyText(container)).not.toContain('Make cards with AI');
    expect(
      screen.queryByRole('button', { name: 'Make cards with AI' })
    ).toBeNull();
    expect(
      screen.queryByRole('link', {
        name: i18n.t('upload.form.aiRescueUpgrade'),
      })
    ).toBeNull();
  }

  it('names no button when a paying user submitted with AI on and got nothing', async () => {
    answerAs('paying');
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
    );
    try {
      const { container } = renderForm();
      await submitTxt(container);
      await expectPlainCopyAndNoOffer(container);
    } finally {
      globalThis.localStorage.removeItem('claude-ai-flashcards');
    }
  });

  it('drops the offer when AI is turned on while the empty screen shows', async () => {
    answerAs('paying');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
    );
    const { container, renderAgain } = renderForm(false);
    await submitTxt(container);
    expect(
      await screen.findByRole('button', { name: 'Make cards with AI' })
    ).toBeInTheDocument();
    renderAgain(true);
    await expectPlainCopyAndNoOffer(container);
  });

  it('drops the offer when the account changed in another tab', async () => {
    answerAs('paying', 7);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
    );
    const { container, renderAgain } = renderForm();
    await submitTxt(container);
    expect(
      await screen.findByRole('button', { name: 'Make cards with AI' })
    ).toBeInTheDocument();
    answerAs('paying', 8);
    renderAgain();
    await expectPlainCopyAndNoOffer(container);
  });

  it('offers a paying user nothing when several files were submitted', async () => {
    answerAs('paying');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
    );
    const { container } = renderForm();
    await submitTxt(container, ['notes.txt', 'more.txt']);
    await expectPlainCopyAndNoOffer(container);
  });

  it.each<Account>(['anon', 'free'])(
    'keeps the %s upgrade link honest when several files were submitted',
    async (account) => {
      answerAs(account);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(emptyResponse('no_toggles'))
      );
      const { container } = renderForm();
      await submitTxt(container, ['notes.txt', 'more.txt']);
      await screen.findByRole('link', {
        name: i18n.t('upload.form.aiRescueUpgrade'),
      });
      expect(emptyBodyText(container)).not.toContain('Make cards with AI');
    }
  );
});
