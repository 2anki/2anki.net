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
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { AiGiftUploadCard, type HoldChosenFiles } from './AiGiftUploadCard';
import { getAiGift, type AiGiftStatus } from '../../../../lib/backend/aiGift';
import { useAiGift } from '../../../../lib/hooks/useAiGift';
import { AiGiftCreditsPill } from '../../../../components/AiGift/AiGiftCreditsPill';
import { track } from '../../../../lib/analytics/track';
import {
  createHeldGiftFileStore,
  createMemoryHeldGiftFileStore,
} from '../../../../lib/aiGift/heldGiftFile';
import {
  memoryRecords,
  type HeldFileStore as HeldGiftFileStore,
} from '../../../../lib/upload/heldFile';
import { readGiftHandoff } from '../../../../lib/aiGift/giftHandoff';
import { takeGiftSignupOrigin } from '../../../../lib/aiGift/giftSignupOrigin';
import { reportUploadZoneActivity } from '../../../../lib/upload/uploadZoneActivity';
import i18n from '../../../../lib/i18n';
import { SUPPORTED_LANGUAGES } from '../../../../lib/i18n';
import styles from './AiGiftUploadCard.module.css';
import cardCss from './AiGiftUploadCard.module.css?raw';

vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../../../lib/backend/aiGift', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../lib/backend/aiGift')>()),
  getAiGift: vi.fn(),
}));

const TERMS = {
  credits: 100,
  validDays: 7,
  endsAt: '2026-12-04T22:00:00.000Z',
  feedbackDue: false,
};
const OPEN_SIGNED_OUT: AiGiftStatus = {
  state: 'open',
  hasCredits: false,
  ...TERMS,
};
const OPEN_SIGNED_IN: AiGiftStatus = {
  state: 'open',
  hasCredits: true,
  nextUploadUsesCredits: true,
  switchOnByDefault: true,
  ...TERMS,
};
const CLOSED: AiGiftStatus = { state: 'closed', feedbackDue: false };

let handedOff: unknown = null;
let handedOffTo = '';
let heldFiles: HeldGiftFileStore;

function LocationProbe() {
  const location = useLocation();
  handedOff = location.state;
  handedOffTo = location.pathname;
  return null;
}

let hold: HoldChosenFiles | undefined;

function StatusProbe() {
  return <p>status {useAiGift(true)?.state ?? 'loading'}</p>;
}

function cardTree(
  queryClient: QueryClient,
  signedIn: boolean | undefined,
  aiChosen?: boolean
) {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <LocationProbe />
                <AiGiftUploadCard
                  signedIn={signedIn}
                  heldFiles={heldFiles}
                  aiChosen={aiChosen}
                >
                  {(holdChosenFiles) => {
                    hold = holdChosenFiles;
                    return <div data-testid="upload-form">the upload form</div>;
                  }}
                </AiGiftUploadCard>
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderCard(signedIn: boolean | undefined, aiChosen?: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = render(cardTree(queryClient, signedIn, aiChosen));
  return {
    ...result,
    rerenderChosen: (next: boolean) =>
      result.rerender(cardTree(queryClient, signedIn, next)),
  };
}

function file(name: string, size = 400) {
  return new File([new Uint8Array(size)], name);
}

function dropOn(target: Element, files: File[]) {
  fireEvent.drop(target, { dataTransfer: { files, items: [] } });
}

function eventsNamed(name: string) {
  return vi.mocked(track).mock.calls.filter(([event]) => event === name);
}

const chooseAi = () =>
  fireEvent.click(screen.getByRole('button', { name: 'With Claude' }));
const chooseNotion = () =>
  fireEvent.click(screen.getByRole('button', { name: 'As written' }));

beforeEach(() => {
  vi.mocked(track).mockClear();
  vi.mocked(getAiGift).mockReset();
  heldFiles = createMemoryHeldGiftFileStore();
  handedOff = null;
  handedOffTo = '';
  hold = undefined;
  globalThis.sessionStorage.clear();
  globalThis.localStorage.clear();
  reportUploadZoneActivity('idle');
});

afterEach(() => {
  reportUploadZoneActivity('absent');
});

describe('the upload card with the gift off or not for this account', () => {
  it.each<[string, AiGiftStatus, boolean]>([
    ['the gift is off or ended', CLOSED, false],
    ['the gift total is full', { state: 'full', feedbackDue: false }, false],
    ['a signed-in account has no credits', CLOSED, true],
    [
      'a signed-in grant is used up',
      {
        state: 'claimed',
        ...TERMS,
        credits: 0,
        hasCredits: false,
        expiresAt: '2026-12-02T12:00:00.000Z',
        firstUsed: true,
      },
      true,
    ],
  ])(
    'shows the upload form exactly as before when %s',
    async (_case, status, signedIn) => {
      vi.mocked(getAiGift).mockResolvedValue(status);
      renderCard(signedIn);

      await waitFor(() => expect(getAiGift).toHaveBeenCalled());
      expect(screen.getByTestId('upload-form')).toBeVisible();
      expect(screen.queryByRole('group')).toBeNull();
      expect(screen.queryByText(/Free account needed/)).toBeNull();
      expect(hold).toBeUndefined();
      expect(eventsNamed('upload_card_viewed')).toEqual([]);
    }
  );

  it('shows a signed-out visitor no AI mode, Free pill or sign-up when the server answers full for their network', async () => {
    vi.mocked(getAiGift).mockResolvedValue({
      state: 'full',
      feedbackDue: false,
    });
    renderCard(false);

    await waitFor(() => expect(getAiGift).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'With Claude' })).toBeNull();
    expect(screen.queryByText('Free')).toBeNull();
    expect(screen.queryByLabelText('Email')).toBeNull();
    expect(screen.getByTestId('upload-form')).toBeVisible();
  });

  it('waits for the session before offering anything', async () => {
    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_OUT);
    renderCard(undefined);

    await waitFor(() => expect(getAiGift).toHaveBeenCalled());
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.getByTestId('upload-form')).toBeVisible();
  });
});

describe('the upload card for a signed-out pass holder', () => {
  it('offers no free account and no sign-up to someone who already paid with a pass', async () => {
    globalThis.localStorage.setItem('2anki_pass_token', 'cs_pass');
    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_OUT);
    renderCard(false);

    await waitFor(() => expect(getAiGift).toHaveBeenCalled());
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByText(/Free account needed/)).toBeNull();
    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(hold).toBeUndefined();
  });
});

describe('the upload card when the page asks a signed-out visitor about Claude', () => {
  beforeEach(() => {
    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_OUT);
  });

  it('shows no switch and no footnote, and keeps the form while Claude is not chosen', async () => {
    renderCard(false, false);

    await waitFor(() =>
      expect(eventsNamed('upload_card_viewed')).toEqual([
        ['upload_card_viewed', { surface: 'upload_card', signed_in: false }],
      ])
    );
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByText(/Free account needed/)).toBeNull();
    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
  });

  it('follows the page into the AI dropzone and the sign-up, and back to the form', async () => {
    const { rerenderChosen } = renderCard(false, true);

    expect(await screen.findByTestId('ai-notes-dropzone')).toBeInTheDocument();
    expect(screen.getByTestId('upload-form')).not.toBeVisible();

    rerenderChosen(false);
    expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
    expect(screen.getByTestId('upload-form')).toBeVisible();

    rerenderChosen(true);
    dropOn(screen.getByTestId('ai-notes-dropzone'), [file('lecture.pdf')]);
    expect(
      await screen.findByText(
        'Holiday special: create a free account and Claude makes this deck. One gift per account. Your file stays right here.'
      )
    ).toBeInTheDocument();
    expect(eventsNamed('file_dropped')).toEqual([
      [
        'file_dropped',
        {
          surface: 'upload_card',
          mode: 'ai',
          via: 'card',
          signed_in: false,
          format: 'pdf',
        },
      ],
    ]);
    expect(eventsNamed('ai_mode_selected')).toEqual([]);
  });

  it('drops the file kept for sign-up and shows the form again when Claude is unticked', async () => {
    const { rerenderChosen } = renderCard(false, true);
    dropOn(await screen.findByTestId('ai-notes-dropzone'), [
      file('lecture.pdf'),
    ]);
    await screen.findByText(
      'Holiday special: create a free account and Claude makes this deck. One gift per account. Your file stays right here.'
    );
    await act(async () => {});
    const eventsBefore = vi.mocked(track).mock.calls.length;

    rerenderChosen(false);

    expect(
      screen.queryByText(
        'Holiday special: create a free account and Claude makes this deck. One gift per account. Your file stays right here.'
      )
    ).toBeNull();
    expect(screen.queryByText('lecture.pdf')).toBeNull();
    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(vi.mocked(track).mock.calls).toHaveLength(eventsBefore);

    rerenderChosen(true);
    expect(screen.getByTestId('ai-notes-dropzone')).toBeInTheDocument();
    expect(screen.queryByText('lecture.pdf')).toBeNull();
    await act(async () => {});
    expect(await heldFiles.take()).toBeNull();
  });

  it('takes a file the gift reads from the page, and leaves one it does not read to the upload form', async () => {
    renderCard(false, true);
    await screen.findByTestId('ai-notes-dropzone');

    let tookApkg: boolean | undefined;
    act(() => {
      tookApkg = hold?.([file('deck.apkg')]);
    });
    expect(tookApkg).toBe(false);

    let tookPdf: boolean | undefined;
    act(() => {
      tookPdf = hold?.([file('lecture.pdf')]);
    });
    expect(tookPdf).toBe(true);
  });

  it('records a signed-in account choosing the AI mode once per page view, however often it is chosen', async () => {
    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_IN);
    renderCard(true);
    await screen.findByRole('group');

    chooseAi();
    chooseNotion();
    chooseAi();

    expect(eventsNamed('ai_mode_selected')).toEqual([
      ['ai_mode_selected', { surface: 'upload_card', signed_in: true }],
    ]);
  });

  it('keeps the switch for a signed-in account, whatever the page passes', async () => {
    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_IN);
    renderCard(true, true);

    expect(
      await screen.findByRole('button', { name: 'As written' })
    ).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('the upload card for a signed-out visitor who chose Claude on the page', () => {
  const openAiDropzone = async () => {
    renderCard(false, true);
    return screen.findByTestId('ai-notes-dropzone');
  };

  beforeEach(() => {
    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_OUT);
  });

  it('shows the AI dropzone with its one Choose file button, and no switch or footnote', async () => {
    await openAiDropzone();

    expect(screen.getByText('Drop a PDF, photo or notes')).toBeInTheDocument();
    expect(screen.getByText('Claude writes the cards')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Choose file' })).toHaveLength(
      1
    );
    expect(screen.getByTestId('upload-form')).not.toBeVisible();
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByRole('button', { name: 'With Claude' })).toBeNull();
    expect(screen.queryByText(/Free account needed/)).toBeNull();
  });

  it('marks the dropzone while a file is dragged over it, and clears it on leave', async () => {
    const zone = await openAiDropzone();

    fireEvent.dragEnter(zone);
    expect(zone).toHaveClass(styles.dropzoneOver);

    fireEvent.dragLeave(zone);
    expect(zone).not.toHaveClass(styles.dropzoneOver);
  });

  it.each(['lecture.pdf', 'board.jpg', 'notes.txt', 'notes.md', 'export.zip'])(
    'keeps %s as a row and puts the sign-up in the same card',
    async (name) => {
      await openAiDropzone();

      dropOn(screen.getByTestId('ai-notes-dropzone'), [file(name, 2048)]);

      expect(await screen.findByText(name)).toBeInTheDocument();
      expect(screen.getByText('2 KB')).toBeInTheDocument();
      expect(
        await screen.findByText(
          'Holiday special: create a free account and Claude makes this deck. One gift per account. Your file stays right here.'
        )
      ).toBeInTheDocument();
      expect(screen.getByLabelText('Email')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Google/ })).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
    }
  );

  it('says the file cannot be kept, and never that it stays, when the browser cannot store it', async () => {
    heldFiles = createHeldGiftFileStore(memoryRecords(false));
    await openAiDropzone();

    dropOn(screen.getByTestId('ai-notes-dropzone'), [file('lecture.pdf')]);

    expect(
      await screen.findByText(
        "This browser can't keep your file while you sign up. Create your account, then drop the file again."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Your file stays right here/)).toBeNull();
  });

  it.each(['deck.apkg', 'cards.xml', 'book.epub'])(
    'refuses %s with a plain line and keeps the dropzone',
    async (name) => {
      await openAiDropzone();

      dropOn(screen.getByTestId('ai-notes-dropzone'), [file(name)]);

      expect(
        screen.getByText(
          'Claude cards read PDFs, photos, notes and Notion zip files. Try one of those.'
        )
      ).toBeInTheDocument();
      expect(screen.queryByText(name)).toBeNull();
      expect(eventsNamed('file_dropped')).toEqual([]);
    }
  );

  it('records the drop with its mode and type, never the file name', async () => {
    await openAiDropzone();

    dropOn(screen.getByTestId('ai-notes-dropzone'), [file('Week 3 notes.pdf')]);

    await screen.findByText('Week 3 notes.pdf');
    expect(eventsNamed('file_dropped')).toEqual([
      [
        'file_dropped',
        {
          surface: 'upload_card',
          mode: 'ai',
          via: 'card',
          signed_in: false,
          format: 'pdf',
        },
      ],
    ]);
  });

  it.each(['Google', 'Notion', 'Microsoft', 'Apple'])(
    'tags a %s sign-up started from the card with its origin, for the funnel',
    async (provider) => {
      await openAiDropzone();
      dropOn(screen.getByTestId('ai-notes-dropzone'), [file('lecture.pdf')]);

      fireEvent.click(
        await screen.findByRole('link', { name: new RegExp(provider) })
      );

      expect(eventsNamed('signup_started')).toEqual([
        [
          'signup_started',
          {
            method: provider.toLowerCase(),
            signup_origin: 'upload_card_ai',
          },
        ],
      ]);
      expect(takeGiftSignupOrigin()).toBe('upload_card_ai');
    }
  );

  it('tags an email sign-up started from the card with its origin', async () => {
    await openAiDropzone();
    dropOn(screen.getByTestId('ai-notes-dropzone'), [file('lecture.pdf')]);

    fireEvent.focus(await screen.findByLabelText('Email'));

    expect(eventsNamed('signup_started')).toEqual([
      ['signup_started', { method: 'email', signup_origin: 'upload_card_ai' }],
    ]);
  });

  it('hands the file back after sign-up, so the person never picks it again', async () => {
    const first = renderCard(false, true);
    await screen.findByTestId('ai-notes-dropzone');
    dropOn(screen.getByTestId('ai-notes-dropzone'), [
      file('lecture.txt', 4096),
    ]);
    await screen.findByText('lecture.txt');
    await screen.findByText(/Your file stays right here/);
    first.unmount();

    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_IN);
    renderCard(true);

    expect(await screen.findByText('lecture.txt')).toBeInTheDocument();
    expect(
      await screen.findByRole('switch', {
        name: 'Claude writes the cards (uses credits)',
      })
    ).toBeChecked();
  });

  it.each<[string, AiGiftStatus]>([
    ['a paying account with no grant, or the gift switched off', CLOSED],
    ['a full gift total or network', { state: 'full', feedbackDue: false }],
  ])(
    'shows the kept file with why the credits do not apply, and converts it only on a click, after sign-in to %s',
    async (_case, status) => {
      const kept = file('lecture.pdf');
      const first = renderCard(false, true);
      await screen.findByTestId('ai-notes-dropzone');
      dropOn(screen.getByTestId('ai-notes-dropzone'), [kept]);
      await screen.findByText(/Your file stays right here/);
      first.unmount();

      vi.mocked(getAiGift).mockResolvedValue(status);
      renderCard(true);

      expect(
        await screen.findByText(
          'Free AI credits are not available for this upload, so it will be converted the usual way.'
        )
      ).toBeInTheDocument();
      expect(screen.getByText('lecture.pdf')).toBeInTheDocument();
      expect(readGiftHandoff(handedOff)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Convert' }));

      await waitFor(() =>
        expect(readGiftHandoff(handedOff)).toEqual({
          files: [kept],
          claude: null,
          from: 'home',
        })
      );
      expect(handedOffTo).toBe('/upload/');
    }
  );

  it.each<[string, AiGiftStatus]>([
    [
      'whose grant has ended, free or paying',
      { state: 'closed', feedbackDue: false, hadGift: true },
    ],
    [
      'whose grant is spent, free or paying (the server sends both the same body)',
      {
        state: 'claimed',
        credits: 0,
        hasCredits: false,
        expiresAt: '2026-12-08T12:00:00.000Z',
        validDays: 7,
        endsAt: '2027-01-02T12:00:00.000Z',
        feedbackDue: false,
      },
    ],
  ])(
    'tells an account %s that it already had its one gift when its kept file comes back',
    async (_case, status) => {
      const kept = file('lecture.pdf');
      const first = renderCard(false, true);
      await screen.findByTestId('ai-notes-dropzone');
      dropOn(screen.getByTestId('ai-notes-dropzone'), [kept]);
      await screen.findByText(/Your file stays right here/);
      first.unmount();

      vi.mocked(getAiGift).mockResolvedValue(status);
      renderCard(true);

      expect(
        await screen.findByText(
          'This account already had its free AI credits (one gift per account), so this upload will be converted the usual way.'
        )
      ).toBeInTheDocument();
      expect(readGiftHandoff(handedOff)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Convert' }));

      await waitFor(() =>
        expect(readGiftHandoff(handedOff)).toEqual({
          files: [kept],
          claude: null,
          from: 'home',
        })
      );
      expect(handedOffTo).toBe('/upload/');
    }
  );

  it('forgets a removed file, so it does not come back after sign-up, and forgets the card origin', async () => {
    const first = renderCard(false, true);
    await screen.findByTestId('ai-notes-dropzone');
    dropOn(screen.getByTestId('ai-notes-dropzone'), [file('lecture.pdf')]);
    await screen.findByText(/Your file stays right here/);

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByText('lecture.pdf')).toBeNull());
    first.unmount();
    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_IN);
    renderCard(true);

    await screen.findByRole('group');
    expect(screen.queryByText('lecture.pdf')).toBeNull();
    expect(takeGiftSignupOrigin()).toBeNull();
  });

  it('deletes an expired kept file on a visit that never signs in', async () => {
    let now = 0;
    const records = memoryRecords(true);
    heldFiles = createHeldGiftFileStore(records, () => now);
    await heldFiles.save([file('lecture.pdf')]);
    now = 61 * 60 * 1000;

    renderCard(false, false);

    await waitFor(async () => expect(await records.get()).toBeNull());
  });

  it('leaves files to the upload form while Claude is not chosen', async () => {
    renderCard(false, false);
    await waitFor(() => expect(hold).toBeDefined());

    expect(hold?.([file('export.zip')])).toBe(false);
  });
});

describe('the convert step for an account with gift credits', () => {
  beforeEach(() => {
    vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_IN);
  });

  async function dropInAiMode(files: File[]) {
    renderCard(true);
    await screen.findByRole('group');
    chooseAi();
    dropOn(screen.getByTestId('ai-notes-dropzone'), files);
  }

  it('shows the switch on by default with the cost and the stop line before converting', async () => {
    await dropInAiMode([file('notes.txt', 60_000)]);

    expect(
      await screen.findByRole('switch', {
        name: 'Claude writes the cards (uses credits)',
      })
    ).toBeChecked();
    expect(
      screen.getByText(
        'About 15 credits, 100 left. Claude stops when your credits run out.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'Make my deck' })
    ).toHaveLength(1);
    expect(eventsNamed('ai_toggle_shown')).toEqual([
      [
        'ai_toggle_shown',
        expect.objectContaining({
          surface: 'upload_card',
          on: true,
          estimate: 15,
          fits: true,
          format: 'txt',
        }),
      ],
    ]);
  });

  it('shows no number for a PDF, only what is left and that Claude stops', async () => {
    await dropInAiMode([file('scan.pdf', 2_000_000)]);

    expect(
      await screen.findByText(
        '100 credits left. Claude stops when your credits run out.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeChecked();
  });

  it('says when the cost is more than is left and starts with the switch off', async () => {
    await dropInAiMode([file('notes.txt', 600_000)]);

    expect(
      await screen.findByText(
        'About 120 credits, more than the 100 you have left. Claude stops when your credits run out.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('switch')).not.toBeChecked();
  });

  it('starts with the switch off when the server says the account chose against Claude', async () => {
    vi.mocked(getAiGift).mockResolvedValue({
      ...OPEN_SIGNED_IN,
      switchOnByDefault: false,
    });
    await dropInAiMode([file('lecture.txt')]);

    expect(await screen.findByRole('switch')).not.toBeChecked();
  });

  it('hands the files and the switch value to the upload form, recording no choice for a switch left as it was', async () => {
    const notes = file('notes.txt');
    await dropInAiMode([notes]);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Make my deck' })
    );

    await waitFor(() =>
      expect(readGiftHandoff(handedOff)).toEqual({
        files: [notes],
        claude: true,
        from: 'home',
      })
    );
    expect(handedOffTo).toBe('/upload/');
    expect(globalThis.localStorage.getItem('ai-choice-at')).toBeNull();
    expect(eventsNamed('ai_toggle_on')).toEqual([
      ['ai_toggle_on', { surface: 'upload_card', changed: false }],
    ]);
  });

  it('records a switch turned off as the person’s own choice', async () => {
    await dropInAiMode([file('notes.txt')]);
    fireEvent.click(await screen.findByRole('switch'));

    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

    await waitFor(() => expect(readGiftHandoff(handedOff)?.claude).toBe(false));
    expect(globalThis.localStorage.getItem('ai-choice-at')).toMatch(/^\d+$/);
    expect(eventsNamed('upload_ai_turned_off')).toEqual([
      ['upload_ai_turned_off', { surface: 'convert_step' }],
    ]);
  });

  it('sends a photo straight on to Photo to Deck, with no switch', async () => {
    const photo = file('board.jpg');
    await dropInAiMode([photo]);

    await waitFor(() =>
      expect(readGiftHandoff(handedOff)).toEqual({
        files: [photo],
        claude: null,
        from: 'home',
      })
    );
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('shows the switch for a Notion zip chosen through the form, and leaves an Anki deck to the form', async () => {
    renderCard(true);
    await screen.findByRole('group');

    expect(hold?.([file('deck.apkg')])).toBe(false);
    let taken = false;
    act(() => {
      taken = hold?.([file('export.zip', 1_000)]) ?? false;
    });

    expect(taken).toBe(true);
    expect(screen.getByText('export.zip')).toBeInTheDocument();
  });

  it('says Claude writes the cards on the switch for a Notion zip chosen in As written mode', async () => {
    renderCard(true);
    await screen.findByRole('group');
    expect(
      screen.getByRole('button', { name: 'As written', pressed: true })
    ).toBeInTheDocument();

    act(() => {
      hold?.([file('export.zip', 1_000)]);
    });

    expect(
      await screen.findByRole('switch', {
        name: 'Claude writes the cards (uses credits)',
      })
    ).toBeInTheDocument();
  });

  it.each(['export.zip', 'lecture.pdf', 'slides.pptx'])(
    'starts with the switch off for %s chosen in As written mode, and converts it as written',
    async (name) => {
      const chosen = file(name, 1_000);
      renderCard(true);
      await screen.findByRole('group');
      act(() => {
        hold?.([chosen]);
      });

      expect(await screen.findByRole('switch')).not.toBeChecked();
      expect(eventsNamed('ai_toggle_shown')).toEqual([
        ['ai_toggle_shown', expect.objectContaining({ on: false })],
      ]);

      fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

      await waitFor(() =>
        expect(readGiftHandoff(handedOff)).toEqual({
          files: [chosen],
          claude: false,
          from: 'home',
        })
      );
    }
  );

  it('starts with the switch on for a file dropped in the With Claude mode', async () => {
    await dropInAiMode([file('lecture.pdf', 1_000)]);

    expect(await screen.findByRole('switch')).toBeChecked();
    expect(eventsNamed('ai_toggle_shown')).toEqual([
      ['ai_toggle_shown', expect.objectContaining({ on: true })],
    ]);
  });

  it('hands a file chosen in As written mode to Claude when the person turns the switch on', async () => {
    const chosen = file('export.zip', 1_000);
    renderCard(true);
    await screen.findByRole('group');
    act(() => {
      hold?.([chosen]);
    });
    fireEvent.click(await screen.findByRole('switch'));

    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

    await waitFor(() =>
      expect(readGiftHandoff(handedOff)).toEqual({
        files: [chosen],
        claude: true,
        from: 'home',
      })
    );
    expect(eventsNamed('ai_toggle_on')).toEqual([
      ['ai_toggle_on', { surface: 'upload_card', changed: true }],
    ]);
  });

  it('starts off for a file chosen As written even when Claude is on in Card options, and leaves that setting alone', async () => {
    globalThis.localStorage.setItem('claude-ai-flashcards', 'true');
    const chosen = file('lecture.pdf', 1_000);
    renderCard(true);
    await screen.findByRole('group');
    act(() => {
      hold?.([chosen]);
    });

    expect(await screen.findByRole('switch')).not.toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

    await waitFor(() =>
      expect(readGiftHandoff(handedOff)).toEqual({
        files: [chosen],
        claude: false,
        from: 'home',
      })
    );
    expect(globalThis.localStorage.getItem('claude-ai-flashcards')).toBe(
      'true'
    );
  });

  it('keeps the cost line under the switch while it is off, so the person sees what turning it on would spend', async () => {
    renderCard(true);
    await screen.findByRole('group');
    act(() => {
      hold?.([file('notes.txt', 60_000)]);
    });

    expect(await screen.findByRole('switch')).not.toBeChecked();
    expect(
      screen.getByText(
        'About 15 credits, 100 left. Claude stops when your credits run out.'
      )
    ).toBeInTheDocument();
  });

  it('says how many free credits are left under the card, with no deck count', async () => {
    renderCard(true);

    expect(
      await screen.findByText('Holiday special: 100 free credits left')
    ).toBeInTheDocument();
  });

  it('says how many free credits are left, with no word on the month, when the next upload cannot be read', async () => {
    vi.mocked(getAiGift).mockResolvedValue({
      ...OPEN_SIGNED_IN,
      nextUploadUsesCredits: null,
      switchOnByDefault: null,
    });
    renderCard(true);

    expect(
      await screen.findByText('Holiday special: 100 free credits left')
    ).toBeInTheDocument();
    expect(screen.queryByText(/this month/)).toBeNull();
    expect(hold?.([file('notes.txt')])).toBe(false);
  });

  it('says a conversion is using the credits while one runs', async () => {
    vi.mocked(getAiGift).mockResolvedValue({
      state: 'claimed',
      ...TERMS,
      hasCredits: true,
      expiresAt: '2026-12-02T12:00:00.000Z',
      firstUsed: true,
      inUse: true,
      nextUploadUsesCredits: false,
      switchOnByDefault: false,
    });
    renderCard(true);

    expect(
      await screen.findByText(
        'A conversion is using your free AI credits right now.'
      )
    ).toBeInTheDocument();
  });

  describe('when the last status read says a conversion is using the credits', () => {
    const IN_USE: AiGiftStatus = {
      state: 'claimed',
      ...TERMS,
      hasCredits: true,
      expiresAt: '2026-12-02T12:00:00.000Z',
      firstUsed: true,
      inUse: true,
      nextUploadUsesCredits: false,
      switchOnByDefault: false,
    };
    const DONE: AiGiftStatus = {
      ...IN_USE,
      inUse: false,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
    };

    async function renderInUse() {
      vi.mocked(getAiGift).mockResolvedValueOnce(IN_USE);
      renderCard(true);
      await screen.findByText(
        'A conversion is using your free AI credits right now.'
      );
    }

    function chooseThroughForm(files: File[]) {
      let taken = false;
      act(() => {
        taken = hold?.(files) ?? false;
      });
      return taken;
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('asks again when a file is chosen, and offers Claude with the switch off once that conversion is done', async () => {
      await renderInUse();
      vi.mocked(getAiGift).mockResolvedValue(DONE);

      expect(chooseThroughForm([file('second.txt')])).toBe(true);

      expect(await screen.findByRole('switch')).not.toBeChecked();
      expect(screen.getByText('second.txt')).toBeInTheDocument();
      expect(readGiftHandoff(handedOff)).toBeNull();
    });

    it('asks again for a file dropped in the Claude mode', async () => {
      await renderInUse();
      vi.mocked(getAiGift).mockResolvedValue(DONE);
      chooseAi();

      dropOn(screen.getByTestId('ai-notes-dropzone'), [file('second.txt')]);

      expect(await screen.findByRole('switch')).toBeChecked();
    });

    it('converts the file the usual way while that conversion still runs', async () => {
      await renderInUse();
      vi.mocked(getAiGift).mockResolvedValue(IN_USE);
      const second = file('second.txt');

      expect(chooseThroughForm([second])).toBe(true);

      await waitFor(() =>
        expect(readGiftHandoff(handedOff)).toEqual({
          files: [second],
          claude: null,
          from: 'home',
        })
      );
      expect(screen.queryByRole('switch')).toBeNull();
    });

    it('converts nothing when the file is removed before the answer comes', async () => {
      await renderInUse();
      let answer: (status: AiGiftStatus) => void = () => {};
      vi.mocked(getAiGift).mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        })
      );
      chooseThroughForm([file('second.txt')]);

      fireEvent.click(screen.getByRole('button', { name: /remove/i }));
      await act(async () => answer(IN_USE));

      expect(readGiftHandoff(handedOff)).toBeNull();
      expect(screen.queryByText('second.txt')).toBeNull();
    });

    it('offers Claude at the monthly limit once that conversion is done', async () => {
      await renderInUse();
      act(() => reportUploadZoneActivity('locked'));
      vi.mocked(getAiGift).mockResolvedValue(DONE);

      chooseThroughForm([file('second.txt')]);

      expect(await screen.findByRole('switch')).not.toBeChecked();
    });

    it('uploads nothing at the monthly limit while that conversion still runs', async () => {
      await renderInUse();
      act(() => reportUploadZoneActivity('locked'));
      vi.mocked(getAiGift).mockResolvedValue(IN_USE);

      expect(chooseThroughForm([file('second.txt')])).toBe(true);
      expect(screen.getByText('second.txt')).toBeInTheDocument();

      await waitFor(() => expect(screen.queryByText('second.txt')).toBeNull());
      expect(readGiftHandoff(handedOff)).toBeNull();
      expect(screen.getByTestId('upload-form')).toBeVisible();
    });

    it('leaves an Anki deck to the form without asking again', async () => {
      await renderInUse();

      expect(chooseThroughForm([file('deck.apkg')])).toBe(false);
      expect(getAiGift).toHaveBeenCalledTimes(1);
    });

    it('converts the file the usual way when the new answer does not come in time', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      await renderInUse();
      vi.mocked(getAiGift).mockReturnValue(new Promise(() => {}));
      const second = file('second.txt');
      chooseThroughForm([second]);

      await act(() => vi.advanceTimersByTimeAsync(3_000));

      expect(readGiftHandoff(handedOff)).toEqual({
        files: [second],
        claude: null,
        from: 'home',
      });
    });

    it('converts the file the usual way and keeps the card when the new read fails', async () => {
      await renderInUse();
      vi.mocked(getAiGift).mockResolvedValue(CLOSED);
      const second = file('second.txt');

      chooseThroughForm([second]);

      await waitFor(() =>
        expect(readGiftHandoff(handedOff)?.files).toEqual([second])
      );
      expect(screen.getByRole('group')).toBeInTheDocument();
    });

    it('asks again when the server could not read the next upload either', async () => {
      const unread: AiGiftStatus = {
        ...IN_USE,
        nextUploadUsesCredits: null,
        switchOnByDefault: null,
      };
      vi.mocked(getAiGift).mockResolvedValue(unread);
      renderCard(true);
      await screen.findByText(
        'A conversion is using your free AI credits right now.'
      );
      const second = file('second.txt');

      expect(chooseThroughForm([second])).toBe(true);

      await waitFor(() =>
        expect(readGiftHandoff(handedOff)).toEqual({
          files: [second],
          claude: null,
          from: 'home',
        })
      );
    });

    it('keeps only the newest file when another is chosen while the first waits', async () => {
      await renderInUse();
      const answers: ((status: AiGiftStatus) => void)[] = [];
      vi.mocked(getAiGift).mockImplementation(
        () => new Promise((resolve) => answers.push(resolve))
      );
      chooseThroughForm([file('second.txt')]);
      chooseThroughForm([file('third.txt')]);

      await act(async () => answers.forEach((answer) => answer(DONE)));

      expect(await screen.findByRole('switch')).not.toBeChecked();
      expect(screen.getByText('third.txt')).toBeInTheDocument();
      expect(screen.queryByText('second.txt')).toBeNull();
      expect(readGiftHandoff(handedOff)).toBeNull();
    });

    it('leaves the form alone for an account whose plan or bought credits pay', async () => {
      vi.mocked(getAiGift).mockResolvedValue({ ...IN_USE, hasCredits: false });
      const queryClient = new QueryClient();
      render(cardTree(queryClient, true));
      render(
        <QueryClientProvider client={queryClient}>
          <StatusProbe />
        </QueryClientProvider>
      );
      await screen.findByText('status claimed');

      expect(getAiGift).toHaveBeenCalledTimes(1);
      expect(hold).toBeUndefined();
      expect(screen.queryByRole('group')).toBeNull();
      expect(screen.getByTestId('upload-form')).toBeVisible();
    });

    it('shows the new answer in the header credits too', async () => {
      vi.mocked(getAiGift).mockResolvedValueOnce(IN_USE);
      const queryClient = new QueryClient();
      render(cardTree(queryClient, true));
      render(
        <QueryClientProvider client={queryClient}>
          <AiGiftCreditsPill signedIn />
        </QueryClientProvider>
      );
      expect(await screen.findByText('100 credits')).toBeInTheDocument();
      vi.mocked(getAiGift).mockResolvedValue({ ...DONE, credits: 64 });

      chooseThroughForm([file('second.txt')]);

      expect(await screen.findByText('64 credits')).toBeInTheDocument();
      expect(getAiGift).toHaveBeenCalledTimes(2);
    });

    it('keeps the new answer when an older read ends after it', async () => {
      vi.mocked(getAiGift).mockResolvedValueOnce(IN_USE);
      const queryClient = new QueryClient();
      render(cardTree(queryClient, true));
      await screen.findByText(
        'A conversion is using your free AI credits right now.'
      );
      let endOlderRead: (status: AiGiftStatus) => void = () => {};
      vi.mocked(getAiGift).mockReturnValueOnce(
        new Promise((resolve) => {
          endOlderRead = resolve;
        })
      );
      void queryClient.invalidateQueries({ queryKey: ['aiGift'] });
      vi.mocked(getAiGift).mockResolvedValue(DONE);
      chooseAi();
      dropOn(screen.getByTestId('ai-notes-dropzone'), [file('second.txt')]);
      expect(await screen.findByRole('switch')).toBeChecked();

      await act(async () => {
        endOlderRead(IN_USE);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(screen.getByRole('switch')).toBeChecked();
    });
  });

  it('shows the form, not the dropzone, while it has a result or a conversion to show', async () => {
    renderCard(true);
    await screen.findByRole('group');
    chooseAi();

    act(() => reportUploadZoneActivity('busy'));

    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
  });
});

describe('the upload card at the monthly card limit', () => {
  const CLAIMED_WITH_CREDITS: AiGiftStatus = {
    state: 'claimed',
    ...TERMS,
    credits: 64,
    hasCredits: true,
    expiresAt: '2026-12-02T12:00:00.000Z',
    firstUsed: true,
    inUse: false,
    nextUploadUsesCredits: true,
    switchOnByDefault: true,
  };

  beforeEach(() => {
    reportUploadZoneActivity('locked');
  });

  async function renderAtLimit(status: AiGiftStatus) {
    vi.mocked(getAiGift).mockResolvedValue(status);
    renderCard(true);
    await waitFor(() => expect(getAiGift).toHaveBeenCalled());
  }

  it('tells an account at the limit whose grant has ended that it had its gift, and converts its kept file only on a click', async () => {
    const kept = file('lecture.pdf');
    await heldFiles.save([kept]);

    await renderAtLimit({ state: 'closed', feedbackDue: false, hadGift: true });

    expect(
      await screen.findByText(
        'This account already had its free AI credits (one gift per account), so this upload will be converted the usual way.'
      )
    ).toBeInTheDocument();
    expect(readGiftHandoff(handedOff)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Convert' }));

    await waitFor(() =>
      expect(readGiftHandoff(handedOff)).toEqual({
        files: [kept],
        claude: null,
        from: 'home',
      })
    );
  });

  it.each<[string, AiGiftStatus]>([
    ['a free account with no grant while the gift is open', OPEN_SIGNED_IN],
    ['a gift holder with credits', CLAIMED_WITH_CREDITS],
  ])('shows %s the limit wall in As written mode', async (_case, status) => {
    await renderAtLimit(status);
    await screen.findByRole('group');

    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
  });

  it.each<[string, AiGiftStatus]>([
    ['a free account with no grant while the gift is open', OPEN_SIGNED_IN],
    ['a gift holder with credits', CLAIMED_WITH_CREDITS],
  ])(
    'lets %s choose a file for Claude in AI mode, and shows the wall again back in As written mode',
    async (_case, status) => {
      await renderAtLimit(status);
      await screen.findByRole('group');

      chooseAi();
      expect(screen.getByTestId('ai-notes-dropzone')).toBeInTheDocument();
      expect(screen.getByTestId('upload-form')).not.toBeVisible();

      chooseNotion();
      expect(screen.getByTestId('upload-form')).toBeVisible();
      expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
    }
  );

  it('keeps the wall in AI mode when the gift cannot pay the next upload', async () => {
    await renderAtLimit({ ...OPEN_SIGNED_IN, nextUploadUsesCredits: false });
    await screen.findByRole('group');

    chooseAi();

    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
  });

  it.each<[string, AiGiftStatus]>([
    ['the gift is off or the grant expired', CLOSED],
    [
      'the grant is used up',
      {
        ...CLAIMED_WITH_CREDITS,
        credits: 0,
        hasCredits: false,
        nextUploadUsesCredits: false,
      },
    ],
    ['the gift total is full', { state: 'full', feedbackDue: false }],
  ])('shows the wall with no AI mode when %s', async (_case, status) => {
    await renderAtLimit(status);

    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByTestId('ai-notes-dropzone')).toBeNull();
  });

  it('shows the wall instead of uploading when the Claude switch is turned off at the convert step', async () => {
    await renderAtLimit(CLAIMED_WITH_CREDITS);
    await screen.findByRole('group');
    chooseAi();
    dropOn(screen.getByTestId('ai-notes-dropzone'), [file('notes.txt')]);
    fireEvent.click(await screen.findByRole('switch'));

    fireEvent.click(screen.getByRole('button', { name: 'Make my deck' }));

    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(readGiftHandoff(handedOff)).toBeNull();
  });

  it('hands a file to Claude with the switch on at the limit', async () => {
    const notes = file('notes.txt');
    await renderAtLimit(CLAIMED_WITH_CREDITS);
    await screen.findByRole('group');
    chooseAi();
    dropOn(screen.getByTestId('ai-notes-dropzone'), [notes]);

    fireEvent.click(
      await screen.findByRole('button', { name: 'Make my deck' })
    );

    await waitFor(() =>
      expect(readGiftHandoff(handedOff)).toEqual({
        files: [notes],
        claude: true,
        from: 'home',
      })
    );
  });

  it('shows the wall for a file Claude does not read, such as a photo', async () => {
    await renderAtLimit(CLAIMED_WITH_CREDITS);
    await screen.findByRole('group');
    chooseAi();

    dropOn(screen.getByTestId('ai-notes-dropzone'), [file('board.jpg')]);

    expect(screen.getByTestId('upload-form')).toBeVisible();
    expect(readGiftHandoff(handedOff)).toBeNull();
  });
});

describe('the upload card on a narrow screen', () => {
  const narrow = cardCss.slice(cardCss.indexOf('@media (max-width: 480px)'));

  it('stretches the switch across and leaves the dropzone as its Choose file button', () => {
    expect(narrow).toMatch(/\.modeSwitch\s*{\s*align-self: stretch;/);
    expect(narrow).toMatch(
      /\.dropIcon,\s*\.dropTitle,\s*\.dropBody\s*{\s*display: none;/
    );
    expect(narrow).toMatch(/\.dropzone \.chooseButton\s*{\s*width: 100%;/);
  });

  it('keeps each segment label on one line at phone width', () => {
    expect(cardCss).toMatch(/\.modeOption\s*{[^}]*white-space: nowrap;/);
    expect(narrow).toMatch(
      /\.modeOption\s*{[^}]*padding: var\(--space-1\) var\(--space-2\);[^}]*font-size: var\(--text-xs\);/
    );
  });
});

describe('the upload card in every language', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([...SUPPORTED_LANGUAGES])(
    'has every string of the card and the convert step in %s',
    async (language) => {
      await i18n.changeLanguage(language);
      vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_IN);
      renderCard(true);
      await screen.findByRole('group');
      fireEvent.click(screen.getAllByRole('button')[1]);
      dropOn(screen.getByTestId('ai-notes-dropzone'), [file('notes.txt')]);
      await screen.findByRole('switch');

      expect(document.body.textContent).not.toMatch(
        /card\.|convert\.|pill\.|\{\{/
      );
    }
  );

  it.each([...SUPPORTED_LANGUAGES])(
    'names the convert switch with the dropzone line that Claude writes the cards in %s',
    async (language) => {
      await i18n.changeLanguage(language);
      vi.mocked(getAiGift).mockResolvedValue(OPEN_SIGNED_IN);
      renderCard(true);
      await screen.findByRole('group');
      act(() => {
        hold?.([file('export.zip', 1_000)]);
      });

      const switchName =
        (await screen.findByRole('switch')).closest('label')?.textContent ?? '';
      expect(switchName).toContain(i18n.t('aiGift:card.dropBody'));
    }
  );
});
