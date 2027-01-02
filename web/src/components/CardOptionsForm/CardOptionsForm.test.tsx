import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
  act,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { CardOptionsForm } from './CardOptionsForm';
import {
  getDefaultNoteTypes,
  getOfficialNoteTypes,
  getUserTemplates,
} from '../../lib/backend/templates';
import { turnOffUploadAi } from '../../lib/data_layer/aiChoice';
import CardOptionModel from '../../lib/data_layer/model/CardOption';
import { cancelPendingSync } from '../../lib/data_layer/userPreferencesSync';
import sharedStyles from '../../styles/shared.module.css';

const mockResetUserCardOptions = vi.fn();
const mockGetSettingsCardOptions = vi.fn();
const mockUseUserLocals = vi.fn();
const mockSaveSettings = vi.fn();
const mockGetSettings = vi.fn();
const mockTrack = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    resetUserCardOptions: mockResetUserCardOptions,
    deleteSettings: vi.fn().mockResolvedValue(undefined),
    saveSettings: (...args: unknown[]) => mockSaveSettings(...args),
    getSettings: (...args: unknown[]) => mockGetSettings(...args),
  }),
}));

vi.mock('../../lib/backend/getSettingsCardOptions', () => ({
  getSettingsCardOptions: () => mockGetSettingsCardOptions(),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

vi.mock('../../lib/backend/templates', () => ({
  getUserTemplates: vi.fn().mockResolvedValue({ templates: [], hiddenIds: [] }),
  getOfficialNoteTypes: vi.fn().mockResolvedValue([]),
  getDefaultNoteTypes: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));

function setUserLocalsPaying(paying: boolean) {
  mockUseUserLocals.mockReturnValue({
    data: paying
      ? { locals: { patreon: false, subscriber: true } }
      : { locals: { patreon: false, subscriber: false } },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
}

function renderForm(
  isLoggedIn: boolean,
  spies: { onReset: () => void; setError: () => void }
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CardOptionsForm
          pageId={null}
          isLoggedIn={isLoggedIn}
          onReset={spies.onReset}
          setError={spies.setError}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderPageForm(spies: { setError: () => void; onSaved?: () => void }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CardOptionsForm
          pageId="page-1"
          pageTitle="Pharmacology"
          isLoggedIn
          onSaved={spies.onSaved}
          setError={spies.setError}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

async function makeDirty() {
  const deckInput = await screen.findByPlaceholderText(
    'Enter deck name (optional)'
  );
  fireEvent.change(deckInput, { target: { value: 'Pharmacology II' } });
  return screen.findByRole('button', { name: 'Save defaults' });
}

describe('CardOptionsForm reset for the account-default view', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    mockGetSettingsCardOptions.mockResolvedValue([]);
    setUserLocalsPaying(false);
    localStorage.clear();
  });

  it('resets anonymous users without calling the auth-only server endpoint', async () => {
    const onReset = vi.fn();
    const setError = vi.fn();
    renderForm(false, { onReset, setError });
    const resetButton = await screen.findByRole('button', {
      name: 'Reset to defaults',
    });
    fireEvent.click(resetButton);
    await waitFor(() => {
      expect(onReset).toHaveBeenCalledTimes(1);
    });
    expect(mockResetUserCardOptions).not.toHaveBeenCalled();
    expect(setError).not.toHaveBeenCalled();
  });

  it('calls the server reset for logged-in users', async () => {
    const onReset = vi.fn();
    const setError = vi.fn();
    renderForm(true, { onReset, setError });
    const resetButton = await screen.findByRole('button', {
      name: 'Reset to defaults',
    });
    fireEvent.click(resetButton);
    await waitFor(() => {
      expect(mockResetUserCardOptions).toHaveBeenCalledTimes(1);
    });
    expect(setError).not.toHaveBeenCalled();
  });

  it('passes a tagged 401 straight through so a login prompt can be shown', async () => {
    const authError = new Error('Authentication required') as Error & {
      status?: number;
    };
    authError.status = 401;
    mockResetUserCardOptions.mockRejectedValue(authError);
    const onReset = vi.fn();
    const setError = vi.fn();
    renderForm(true, { onReset, setError });
    const resetButton = await screen.findByRole('button', {
      name: 'Reset to defaults',
    });
    fireEvent.click(resetButton);
    await waitFor(() => {
      expect(setError).toHaveBeenCalledWith(authError);
    });
    expect(onReset).not.toHaveBeenCalled();
  });

  it('falls back to a generic reset error for a non-auth failure', async () => {
    mockResetUserCardOptions.mockRejectedValue(new Error('boom'));
    const onReset = vi.fn();
    const setError = vi.fn();
    renderForm(true, { onReset, setError });
    const resetButton = await screen.findByRole('button', {
      name: 'Reset to defaults',
    });
    fireEvent.click(resetButton);
    await waitFor(() => {
      expect(setError).toHaveBeenCalledTimes(1);
    });
    const [calledWith] = setError.mock.calls[0];
    expect(calledWith).toBeInstanceOf(Error);
    expect((calledWith as Error).message).not.toBe('boom');
    expect(onReset).not.toHaveBeenCalled();
  });
});

it.each(['account', 'page'])(
  'offers only compatible saved Community layouts for %s settings',
  async (scope) => {
    localStorage.clear();
    localStorage.setItem('template', 'custom');
    setUserLocalsPaying(false);
    mockGetSettingsCardOptions.mockResolvedValue([]);
    function layout(id: string, name: string, front: string) {
      return {
        id,
        name,
        description: '',
        baseType: 'basic',
        tags: ['community'],
        previewData: {},
        noteType: {
          id: 2,
          name,
          type: 0,
          tmpls: [
            {
              name: 'Card',
              ord: 0,
              qfmt: '{{' + front + '}}',
              afmt: '{{Back}}',
            },
          ],
          flds: [
            { name: front, ord: 0 },
            { name: 'Back', ord: 1 },
          ],
          css: '',
        },
      };
    }
    vi.mocked(getDefaultNoteTypes).mockResolvedValueOnce([
      layout('community-prettify-nord', 'Prettify Nord', 'Front'),
    ]);
    vi.mocked(getOfficialNoteTypes).mockResolvedValueOnce([
      {
        ...layout('official-abhiyan-basic', 'Night Mode', 'Front'),
        tags: ['night-mode'],
      },
    ]);
    vi.mocked(getUserTemplates).mockResolvedValueOnce({
      templates: [
        layout('user-french', 'French Delights', 'French'),
        layout('user-library', 'My Library', 'Front'),
      ],
      hiddenIds: [],
    });
    if (scope === 'page') {
      mockGetSettings.mockResolvedValue({ template: 'custom' });
      renderPageForm({ setError: vi.fn() });
    } else {
      renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    }
    const picker = within(await screen.findByLabelText('Basic note type'));
    const saved = await picker.findByRole('option', { name: 'My Library' });
    expect(saved).toHaveValue('My Library');
    expect(saved.closest('optgroup')).toHaveAttribute(
      'label',
      'Your note types'
    );
    expect(
      picker.queryByRole('option', {
        name: /Prettify Nord|French Delights|Night Mode/,
      })
    ).not.toBeInTheDocument();
  }
);

describe('CardOptionsForm reset clears all stored card options', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'cloze',
        'Cloze deletion',
        'Turn code spans into cloze deletions.',
        true
      ),
    ]);
  });

  it('removes the non-checkbox card-option keys from localStorage', async () => {
    localStorage.setItem('deckName', 'Pharmacology');
    localStorage.setItem('font-size', '32');
    localStorage.setItem('template', 'custom');
    localStorage.setItem('mcq-enabled', 'true');
    localStorage.setItem('card-size', 'detailed');
    localStorage.setItem('text-color', '#ff0000');
    localStorage.setItem('toggle-mode', 'open_toggle');
    localStorage.setItem('token', 'session-keep');

    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const resetButton = await screen.findByRole('button', {
      name: 'Reset to defaults',
    });
    fireEvent.click(resetButton);

    await waitFor(() => {
      expect(localStorage.getItem('deckName')).toBeNull();
    });
    expect(localStorage.getItem('font-size')).toBeNull();
    expect(localStorage.getItem('template')).toBeNull();
    expect(localStorage.getItem('mcq-enabled')).toBeNull();
    expect(localStorage.getItem('card-size')).toBeNull();
    expect(localStorage.getItem('text-color')).toBeNull();
    expect(localStorage.getItem('toggle-mode')).toBeNull();
    expect(localStorage.getItem('token')).toBe('session-keep');
  });

  it('turns MCQ off and card size back to medium in the UI after reset', async () => {
    localStorage.setItem('mcq-enabled', 'true');
    localStorage.setItem('card-size', 'detailed');

    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });

    const mcqGroup = await screen.findByRole('group', {
      name: 'Enable multiple choice questions',
    });
    expect(within(mcqGroup).getByRole('button', { name: 'On' })).toHaveClass(
      /segmentActive/
    );

    const sizeGroup = screen.getByRole('group', { name: 'Card size' });
    expect(
      within(sizeGroup).getByRole('button', { name: 'Detailed' })
    ).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));

    await waitFor(() => {
      expect(within(mcqGroup).getByRole('button', { name: 'Off' })).toHaveClass(
        /segmentActive/
      );
    });
    expect(
      within(sizeGroup).getByRole('button', { name: 'Medium' })
    ).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('CardOptionsForm embed-images toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'embed-images',
        'Embed images in cards',
        'Pack image bytes into the deck so cards render offline.',
        true
      ),
    ]);
  });

  it('renders the toggle on by default and writes "false" to localStorage when unticked', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const toggle = await screen.findByRole('checkbox', {
      name: 'Embed images in cards',
    });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(localStorage.getItem('embed-images')).toBe('false');
    });
    expect(toggle).not.toBeChecked();
  });

  it('flipping back to on writes "true" to localStorage', async () => {
    localStorage.setItem('embed-images', 'false');
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const toggle = await screen.findByRole('checkbox', {
      name: 'Embed images in cards',
    });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(localStorage.getItem('embed-images')).toBe('true');
    });
    expect(toggle).toBeChecked();
  });
});

describe('CardOptionsForm code theme picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'no-underline',
        'Remove underlines',
        'Strip underline formatting from card text.',
        false
      ),
    ]);
  });

  it('defaults to GitHub and writes the picked theme to localStorage', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const select = (await screen.findByLabelText(
      'Code theme'
    )) as HTMLSelectElement;
    expect(select.value).toBe('github');

    fireEvent.change(select, { target: { value: 'dracula' } });

    await waitFor(() => {
      expect(localStorage.getItem('code-theme')).toBe('dracula');
    });
    expect(select.value).toBe('dracula');
  });

  it('offers the four documented themes', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    await screen.findByLabelText('Code theme');
    expect(screen.getByRole('option', { name: 'GitHub' })).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'One Dark' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: 'Solarized' })
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Dracula' })).toBeInTheDocument();
  });
});

describe('CardOptionsForm select pickers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    localStorage.setItem('mcq-enabled', 'true');
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'no-underline',
        'Remove underlines',
        'Strip underline formatting from card text.',
        false
      ),
      new CardOptionModel(
        'cloze',
        'Cloze deletion',
        'Turn code spans into cloze deletions.',
        true
      ),
      new CardOptionModel(
        'claude-ai-flashcards',
        'AI flashcards',
        'Let AI write the cards.',
        true
      ),
    ]);
  });

  it.each(['Code theme', 'Language', 'Card style', 'Question'])(
    'styles the %s picker as a shared select so its chevron clears the text',
    async (label) => {
      renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
      const select = await screen.findByLabelText(label);
      expect(select.tagName).toBe('SELECT');
      expect(select).toHaveClass(sharedStyles.select);
    }
  );
});

describe('CardOptionsForm overlapping cloze picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'cloze',
        'Cloze deletion',
        'Turn code spans into cloze deletions.',
        true
      ),
    ]);
  });

  it('writes the picked style to localStorage when cloze is on', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const showAll = await screen.findByRole('button', {
      name: 'Show the whole list',
    });
    expect(showAll).toBeEnabled();

    fireEvent.click(showAll);

    await waitFor(() => {
      expect(localStorage.getItem('overlapping-cloze')).toBe('show-all');
    });
    expect(showAll).toHaveAttribute('aria-pressed', 'true');
  });

  it('disables the picker when cloze is turned off', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const cloze = await screen.findByRole('checkbox', {
      name: 'Cloze deletion',
    });
    fireEvent.click(cloze);

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Show nearby lines only' })
      ).toBeDisabled();
    });
    expect(
      screen.getAllByText('Turn on Cloze deletion cards first.').length
    ).toBeGreaterThan(0);
  });

  it('hides the preview while the style is Off and shows it once a style is picked', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const showAll = await screen.findByRole('button', {
      name: 'Show the whole list',
    });
    expect(
      screen.queryByLabelText('Preview: each card hides one line of the list')
    ).toBeNull();

    fireEvent.click(showAll);

    await waitFor(() => {
      expect(
        screen.getByLabelText('Preview: each card hides one line of the list')
      ).toBeInTheDocument();
    });
  });
});

describe('CardOptionsForm manual TTS picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'cloze',
        'Cloze deletion',
        'Turn code spans into cloze deletions.',
        true
      ),
    ]);
  });

  it('writes the picked language to localStorage and reveals the side selector', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const langSelect = await screen.findByLabelText('Language');

    expect(screen.queryByRole('group', { name: 'Read aloud side' })).toBeNull();

    fireEvent.change(langSelect, { target: { value: 'ja_JP' } });

    await waitFor(() => {
      expect(localStorage.getItem('tts-manual-lang')).toBe('ja_JP');
    });
    expect(
      screen.getByRole('group', { name: 'Read aloud side' })
    ).toBeInTheDocument();
  });

  it('writes the picked side to localStorage', async () => {
    localStorage.setItem('tts-manual-lang', 'ja_JP');
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const bothButton = await screen.findByRole('button', { name: 'Both' });

    fireEvent.click(bothButton);

    await waitFor(() => {
      expect(localStorage.getItem('tts-manual-side')).toBe('both');
    });
    expect(bothButton).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('CardOptionsForm inline-code-toggles-become-cloze sub-option', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'cloze',
        'Cloze deletion',
        'Turn code spans into cloze deletions.',
        true
      ),
      new CardOptionModel(
        'cloze-from-toggle-content',
        'Inline code toggles become cloze',
        "When a toggle's contents contain inline code, hide the code as a cloze and use the toggle header as the hint. Works only when Cloze deletion is on.",
        false
      ),
    ]);
  });

  it('renders the toggle off by default and writes "true" to localStorage when ticked', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const toggle = await screen.findByRole('switch', {
      name: 'Inline code toggles become cloze',
    });
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(localStorage.getItem('cloze-from-toggle-content')).toBe('true');
    });
    expect(toggle).toBeChecked();
  });

  it('disables the toggle when cloze is turned off', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const cloze = await screen.findByRole('checkbox', {
      name: 'Cloze deletion',
    });
    fireEvent.click(cloze);

    await waitFor(() => {
      expect(
        screen.getByRole('switch', {
          name: 'Inline code toggles become cloze',
        })
      ).toBeDisabled();
    });
    expect(
      screen.getAllByText('Turn on Cloze deletion cards first.').length
    ).toBeGreaterThan(0);
  });
});

const PREREQ_SECTION_TAGS =
  'Turn on “Nested toggles become their own cards” first. Cherry-pick also works, but it makes cards only from toggles marked 🍒 and leaves every other toggle out of your deck.';
const CHERRY_DEFAULTS_WARNING =
  'Cherry-pick is on for every upload and Notion page that uses these defaults. Only toggles marked 🍒 become cards, so a page without any 🍒 gives no cards. Mark the toggles you want, or turn Cherry-pick off.';

describe('CardOptionsForm section-tags toggle gated on cherry-pick or nested toggles', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'promote-nested-toggles',
        'Nested toggles become their own cards',
        'Turn every toggle nested inside another toggle into its own card.',
        false
      ),
      new CardOptionModel(
        'cherry',
        'Cherry-pick using 🍒 emoji',
        'Cherry-pick which toggles become cards.',
        false
      ),
      new CardOptionModel(
        'section-tags',
        'Tag a whole section',
        'Strike through a line under a parent toggle to tag every card nested beneath it. Works with “Nested toggles become their own cards” or with Cherry-pick.',
        false
      ),
    ]);
  });

  it('disables the section-tags toggle and shows the prerequisite hint when cherry and nested toggles are off', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const toggle = await screen.findByRole('switch', {
      name: 'Tag a whole section',
    });
    expect(toggle).toBeDisabled();
    expect(screen.getByText(PREREQ_SECTION_TAGS)).toBeInTheDocument();
  });

  it('enables the section-tags toggle once nested toggles become their own cards, with cherry-pick off', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const nested = await screen.findByRole('checkbox', {
      name: 'Nested toggles become their own cards',
    });
    fireEvent.click(nested);

    await waitFor(() => {
      expect(
        screen.getByRole('switch', { name: 'Tag a whole section' })
      ).toBeEnabled();
    });
    expect(screen.queryByText(PREREQ_SECTION_TAGS)).toBeNull();
    expect(
      screen.getByRole('checkbox', { name: 'Cherry-pick using 🍒 emoji' })
    ).not.toBeChecked();
  });

  it('enables the section-tags toggle once cherry-pick is turned on', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const cherry = await screen.findByRole('checkbox', {
      name: 'Cherry-pick using 🍒 emoji',
    });
    fireEvent.click(cherry);

    await waitFor(() => {
      expect(
        screen.getByRole('switch', { name: 'Tag a whole section' })
      ).toBeEnabled();
    });
    expect(screen.queryByText(PREREQ_SECTION_TAGS)).toBeNull();
  });

  it('round-trips the section-tags value to localStorage when cherry is on', async () => {
    localStorage.setItem('cherry', 'true');
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const toggle = await screen.findByRole('switch', {
      name: 'Tag a whole section',
    });
    expect(toggle).toBeEnabled();
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(localStorage.getItem('section-tags')).toBe('true');
    });
    expect(toggle).toBeChecked();
  });
});

describe('CardOptionsForm ai-comprehensive toggle (paid-only)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'ai-comprehensive',
        'Comprehensive AI mode',
        'Aim for hundreds of cards per chapter instead of dozens. Conversions take longer. Paid plans only.',
        false
      ),
    ]);
  });

  it('renders the toggle for a paying user', async () => {
    setUserLocalsPaying(true);
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const toggle = await screen.findByRole('checkbox', {
      name: 'Comprehensive AI mode',
    });
    expect(toggle).not.toBeChecked();
  });

  it('hides the toggle for a non-paying user', async () => {
    setUserLocalsPaying(false);
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    await screen.findByRole('button', { name: 'Reset to defaults' });
    expect(
      screen.queryByRole('checkbox', { name: 'Comprehensive AI mode' })
    ).toBeNull();
  });

  it('round-trips the toggle value to localStorage for a paying user', async () => {
    setUserLocalsPaying(true);
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const toggle = await screen.findByRole('checkbox', {
      name: 'Comprehensive AI mode',
    });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(localStorage.getItem('ai-comprehensive')).toBe('true');
    });
    expect(toggle).toBeChecked();
  });

  it('shows the card-size hint only while comprehensive is checked', async () => {
    setUserLocalsPaying(true);
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const toggle = await screen.findByRole('checkbox', {
      name: 'Comprehensive AI mode',
    });
    expect(screen.queryByText(/set Card size to Detailed/i)).toBeNull();

    fireEvent.click(toggle);

    const hint = await screen.findByText(/set Card size to Detailed/i);
    expect(hint).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Go to Card size' });
    expect(link).toHaveAttribute('href', '#card-size');

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(screen.queryByText(/set Card size to Detailed/i)).toBeNull();
    });
  });
});

describe('CardOptionsForm loads a saved per-page payload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setUserLocalsPaying(false);
    localStorage.clear();
    mockSaveSettings.mockResolvedValue(undefined);
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'no-underline',
        'Remove underlines',
        'Strip underline formatting from card text.',
        false
      ),
    ]);
  });

  it('shows the saved deck name and code theme from a flat payload', async () => {
    mockGetSettings.mockResolvedValue({
      deckName: 'Saved Pharmacology Deck',
      'code-theme': 'dracula',
    });

    renderPageForm({ setError: vi.fn() });

    const deckInput = (await screen.findByPlaceholderText(
      'Enter deck name (optional)'
    )) as HTMLInputElement;
    await waitFor(() => {
      expect(deckInput.value).toBe('Saved Pharmacology Deck');
    });

    const codeTheme = (await screen.findByLabelText(
      'Code theme'
    )) as HTMLSelectElement;
    expect(codeTheme.value).toBe('dracula');
  });

  it('keeps the saved deck name inside a Hotjar-suppressed element', async () => {
    mockGetSettings.mockResolvedValue({ deckName: 'Qzx synthetic deck' });

    renderPageForm({ setError: vi.fn() });

    const deckInput = (await screen.findByPlaceholderText(
      'Enter deck name (optional)'
    )) as HTMLInputElement;
    await waitFor(() => {
      expect(deckInput.value).toBe('Qzx synthetic deck');
    });
    expect(deckInput.closest('[data-hj-suppress]')).not.toBeNull();
  });

  it('opens a Notion page with no saved nested-toggle choice ticked after the upload offer saved it', async () => {
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'promote-nested-toggles',
        'Nested toggles become their own cards',
        'Turn every toggle nested inside another toggle into its own card.',
        false
      ),
    ]);
    localStorage.setItem('promote-nested-toggles', 'true');
    mockGetSettings.mockResolvedValue({ deckName: 'Saved Pharmacology Deck' });

    renderPageForm({ setError: vi.fn() });

    const toggle = await screen.findByRole('checkbox', {
      name: 'Nested toggles become their own cards',
    });
    await waitFor(() => {
      expect(toggle).toBeChecked();
    });
  });

  it('ticks a saved checkbox option from a flat payload', async () => {
    mockGetSettings.mockResolvedValue({ 'no-underline': 'true' });

    renderPageForm({ setError: vi.fn() });

    const toggle = await screen.findByRole('checkbox', {
      name: 'Remove underlines',
    });
    await waitFor(() => {
      expect(toggle).toBeChecked();
    });
  });
});

describe('CardOptionsForm save defaults feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([]);
    mockGetSettings.mockResolvedValue({});
    mockSaveSettings.mockResolvedValue(undefined);
  });

  it('disables the button and shows Saving while the save is in flight', async () => {
    let resolveSave: () => void = () => {};
    mockSaveSettings.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveSave = resolve;
      })
    );
    renderPageForm({ setError: vi.fn() });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Saving' })).toBeDisabled();
    });

    resolveSave();
  });

  it('shows a Defaults saved status that survives the button unmounting', async () => {
    renderPageForm({ setError: vi.fn() });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Defaults saved');
    expect(screen.queryByRole('button', { name: 'Save defaults' })).toBeNull();

    await waitFor(
      () => {
        expect(screen.queryByRole('status')).toBeNull();
      },
      { timeout: 4000 }
    );
  });

  it('shows an inline error and keeps the button enabled when the save fails', async () => {
    const setError = vi.fn();
    mockSaveSettings.mockRejectedValue(new Error('network down'));
    renderPageForm({ setError });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't save your defaults. Try again."
      );
    });
    expect(setError).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Save defaults' })).toBeEnabled();
  });

  it('saves once when the button is clicked twice in quick succession', async () => {
    let resolveSave: () => void = () => {};
    mockSaveSettings.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveSave = resolve;
      })
    );
    renderPageForm({ setError: vi.fn() });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    });

    resolveSave();
  });

  it('does not show the saved status when onSaved navigates away', async () => {
    const onSaved = vi.fn();
    renderPageForm({ setError: vi.fn(), onSaved });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('CardOptionsForm save feedback for the account-default view', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    cancelPendingSync();
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([]);
    fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
  });

  afterEach(() => {
    cancelPendingSync();
    fetchSpy.mockRestore();
    delete document.documentElement.dataset.auth;
  });

  const preferenceCalls = () =>
    fetchSpy.mock.calls.filter(
      ([url]: Parameters<typeof fetch>) => url === '/api/users/me/preferences'
    );

  it('saves a signed-in account to the server and confirms it', async () => {
    document.documentElement.dataset.auth = '1';
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Defaults saved');
    expect(screen.queryByRole('button', { name: 'Save defaults' })).toBeNull();
    expect(preferenceCalls()).toHaveLength(1);
    const [, init] = preferenceCalls()[0] as [string, RequestInit];
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body)).cardOptions).toMatchObject({
      deckName: 'Pharmacology II',
    });
  });

  it('shows an inline error and keeps the button when the server save fails', async () => {
    document.documentElement.dataset.auth = '1';
    fetchSpy.mockResolvedValue(new Response('{}', { status: 500 }));
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't save your defaults. Try again."
      );
    });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save defaults' })).toBeEnabled();
  });

  it('shows an inline error when the server cannot be reached', async () => {
    document.documentElement.dataset.auth = '1';
    fetchSpy.mockRejectedValue(new TypeError('offline'));
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        "Couldn't save your defaults. Try again."
      );
    });
  });

  it('confirms a signed-out save, which stays on this device, without a server call', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Defaults saved');
    expect(localStorage.getItem('deckName')).toBe('Pharmacology II');
    expect(preferenceCalls()).toHaveLength(0);
  });

  it('treats an expired session like a signed-out save and hands over to onSaved', async () => {
    document.documentElement.dataset.auth = '1';
    fetchSpy.mockResolvedValue(new Response('{}', { status: 401 }));
    const onSaved = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CardOptionsForm pageId={null} onSaved={onSaved} setError={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(localStorage.getItem('deckName')).toBe('Pharmacology II');
    expect(preferenceCalls()).toHaveLength(1);
  });

  it('still hands over to onSaved, without the status, when a caller closes the form', async () => {
    document.documentElement.dataset.auth = '1';
    const onSaved = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CardOptionsForm pageId={null} onSaved={onSaved} setError={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does not hand over to onSaved when the server save fails', async () => {
    document.documentElement.dataset.auth = '1';
    fetchSpy.mockResolvedValue(new Response('{}', { status: 500 }));
    const onSaved = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CardOptionsForm pageId={null} onSaved={onSaved} setError={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const saveButton = await makeDirty();

    fireEvent.click(saveButton);

    await screen.findByRole('alert');
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('CardOptionsForm user instructions disclosure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    globalThis.localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'claude-ai-flashcards',
        'AI flashcards',
        'Write the cards with AI.',
        false
      ),
    ]);
    window.location.hash = '';
  });

  it('opens the instructions box when arriving at the pdf-ai anchor', async () => {
    window.location.hash = '#pdf-ai';
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const summary = await screen.findByText(/instructions/i, {
      selector: 'summary',
    });
    expect(summary.closest('details')).toHaveAttribute('open');
  });

  it('keeps the instructions box collapsed without the anchor', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const summary = await screen.findByText(/instructions/i, {
      selector: 'summary',
    });
    expect(summary.closest('details')).not.toHaveAttribute('open');
  });

  it('opens the box when the pdf-ai anchor is reached on an already-mounted form', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const summary = await screen.findByText(/instructions/i, {
      selector: 'summary',
    });
    expect(summary.closest('details')).not.toHaveAttribute('open');

    window.location.hash = '#pdf-ai';
    fireEvent(window, new Event('hashchange'));

    await waitFor(() => {
      expect(summary.closest('details')).toHaveAttribute('open');
    });
  });
});

describe('CardOptionsForm card style picker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(true);
    globalThis.localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'claude-ai-flashcards',
        'AI flashcards',
        'Write the cards with AI.',
        false
      ),
    ]);
  });

  async function enableAiThenFindSelect() {
    fireEvent.click(
      await screen.findByRole('checkbox', {
        name: /Generate flashcards with AI/,
      })
    );
    return screen.findByLabelText('Card style');
  }

  it('is hidden while AI is off, because nothing reads the setting then', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    await screen.findByRole('checkbox', {
      name: /Generate flashcards with AI/,
    });

    expect(screen.queryByLabelText('Card style')).toBeNull();
  });

  it('appears once AI is on, the only path that applies it', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    await enableAiThenFindSelect();

    expect(screen.getByLabelText('Card style')).toBeInTheDocument();
  });

  it('renders the four card style options', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const select = await enableAiThenFindSelect();
    const labels = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(labels).toEqual([
      'Automatic',
      'Cloze',
      'Question and answer',
      'By heading',
    ]);
  });

  it('defaults to Automatic', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const select = await enableAiThenFindSelect();
    expect(select).toHaveValue('');
  });

  it('writes the picked style to localStorage on change', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const select = await enableAiThenFindSelect();
    fireEvent.change(select, { target: { value: 'heading-driven' } });
    expect(localStorage.getItem('card-style')).toBe('heading-driven');
    expect(select).toHaveValue('heading-driven');
  });

  it('fires the card_style_selected event with the chosen style', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const select = await enableAiThenFindSelect();
    fireEvent.change(select, { target: { value: 'cloze' } });
    expect(mockTrack).toHaveBeenCalledWith('card_style_selected', {
      style: 'cloze',
    });
  });
});

describe('CardOptionsForm AI checkbox analytics', () => {
  const aiSwitchEvents = () =>
    mockTrack.mock.calls.filter(
      ([name]) =>
        name === 'upload_ai_turned_on' || name === 'upload_ai_turned_off'
    );

  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    mockGetSettings.mockResolvedValue({});
    setUserLocalsPaying(true);
    globalThis.localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'claude-ai-flashcards',
        'AI flashcards',
        'Write the cards with AI.',
        false
      ),
      new CardOptionModel(
        'embed-images',
        'Embed images in cards',
        'Pack image bytes into the deck so cards render offline.',
        true
      ),
    ]);
  });

  const aiCheckbox = () =>
    screen.findByRole('checkbox', {
      name: /Generate flashcards with AI/,
    });

  it.each([
    { who: 'a paying account', paying: true, isLoggedIn: true },
    { who: 'a signed-in free account', paying: false, isLoggedIn: true },
    { who: 'a signed-out visitor', paying: false, isLoggedIn: false },
  ])(
    'records turning AI cards on and off from the account defaults for $who',
    async ({ paying, isLoggedIn }) => {
      setUserLocalsPaying(paying);
      renderForm(isLoggedIn, { onReset: vi.fn(), setError: vi.fn() });
      const checkbox = await aiCheckbox();

      fireEvent.click(checkbox);
      fireEvent.click(checkbox);

      expect(aiSwitchEvents()).toEqual([
        ['upload_ai_turned_on', { surface: 'card_options' }],
        ['upload_ai_turned_off', { surface: 'card_options' }],
      ]);
      expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
    }
  );

  it('marks the AI cards setting as chosen when a signed-in account switches it', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    fireEvent.click(await aiCheckbox());

    expect(localStorage.getItem('ai-choice-at')).toMatch(/^\d+$/);
  });

  it('shows the PDF default as on, with its hint, until the account chooses', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        locals: { patreon: false, subscriber: true },
        claudeCardsByDefault: true,
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    const checkbox = await aiCheckbox();
    expect(checkbox).toBeChecked();
    expect(
      screen.getByText(/AI writes them when you upload only PDF/)
    ).toBeInTheDocument();

    fireEvent.click(checkbox);

    expect(checkbox).not.toBeChecked();
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('false');
    expect(localStorage.getItem('ai-choice-at')).toMatch(/^\d+$/);
    expect(
      screen.queryByText(/AI writes them when you upload only PDF/)
    ).toBeNull();
  });

  it('clears the PDF default when the account changes AI provider while the form is open', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        locals: { patreon: false, subscriber: true },
        claudeCardsByDefault: true,
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });
    const checkbox = await aiCheckbox();
    expect(checkbox).toBeChecked();

    act(() => turnOffUploadAi());

    expect(checkbox).not.toBeChecked();
    expect(
      screen.queryByText(/AI writes them when you upload only PDF/)
    ).toBeNull();
  });

  it('shows the gift’s PDF default as on, with the gift hint, for an account with no plan', async () => {
    setUserLocalsPaying(false);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(['aiGift', true], {
      state: 'claimed',
      credits: 100,
      expiresAt: '2099-11-27T12:00:00.000Z',
      feedbackDue: false,
      claudeDefaultForPdf: true,
      aiBudgetAvailable: true,
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CardOptionsForm
            pageId={null}
            isLoggedIn
            onReset={vi.fn()}
            setError={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(await aiCheckbox()).toBeChecked();
    expect(
      screen.getByText(/Your free AI credits pay for AI cards/)
    ).toBeInTheDocument();
  });

  it('leaves the switch off for an account with no plan and no gift default, as before', async () => {
    setUserLocalsPaying(false);
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    expect(await aiCheckbox()).not.toBeChecked();
    expect(
      screen.queryByText(/AI writes them when you upload only PDF/)
    ).toBeNull();
  });

  it('keeps a Notion page setting as saved, without the PDF default, when the account has one', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        locals: { patreon: false, subscriber: true },
        claudeCardsByDefault: true,
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    renderPageForm({ setError: vi.fn() });

    expect(await aiCheckbox()).not.toBeChecked();
    expect(
      screen.queryByText(/AI writes them when you upload only PDF/)
    ).toBeNull();
  });

  it('drops the PDF default once two pages make one card is on', async () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        locals: { patreon: false, subscriber: true },
        claudeCardsByDefault: true,
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'claude-ai-flashcards',
        'AI flashcards',
        'Write the cards with AI.',
        false
      ),
      new CardOptionModel(
        'pdf-page-pairs',
        'Two pages make one card',
        'Pair PDF pages.',
        false
      ),
    ]);
    localStorage.setItem('pdf-page-pairs', 'true');
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    expect(await aiCheckbox()).not.toBeChecked();
    expect(
      screen.queryByText(/AI writes them when you upload only PDF/)
    ).toBeNull();
  });

  it('leaves the checkbox as stored when the account has no PDF default', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    expect(await aiCheckbox()).not.toBeChecked();
    expect(
      screen.queryByText(/AI writes them when you upload only PDF/)
    ).toBeNull();
  });

  it('does not mark a choice for a signed-out visitor', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });

    fireEvent.click(await aiCheckbox());

    expect(localStorage.getItem('ai-choice-at')).toBeNull();
  });

  it('does not mark a choice when another checkbox changes', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Embed images in cards' })
    );

    expect(localStorage.getItem('ai-choice-at')).toBeNull();
  });

  it.each([
    { who: 'a signed-out visitor', isLoggedIn: false },
    { who: 'a signed-in account', isLoggedIn: true },
  ])(
    'marks page pairs as chosen when $who switches it',
    async ({ isLoggedIn }) => {
      mockGetSettingsCardOptions.mockResolvedValue([
        new CardOptionModel(
          'pdf-page-pairs',
          'Two pages make one card',
          'Pair PDF pages.',
          false
        ),
      ]);
      localStorage.setItem('pdf-page-pairs', 'true');
      renderForm(isLoggedIn, { onReset: vi.fn(), setError: vi.fn() });

      fireEvent.click(
        await screen.findByRole('checkbox', { name: 'Two pages make one card' })
      );

      expect(localStorage.getItem('pdf-page-pairs')).toBe('false');
      expect(localStorage.getItem('pdf-page-pairs-chosen')).toBe('true');
    }
  );

  it('does not mark page pairs as chosen when another checkbox changes', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });

    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Embed images in cards' })
    );

    expect(localStorage.getItem('pdf-page-pairs-chosen')).toBeNull();
  });

  it('records nothing for other checkboxes', async () => {
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Embed images in cards' })
    );

    expect(aiSwitchEvents()).toEqual([]);
  });

  it('records nothing on a single page, which leaves the upload setting alone', async () => {
    renderPageForm({ setError: vi.fn() });

    fireEvent.click(await aiCheckbox());

    expect(aiSwitchEvents()).toEqual([]);
    expect(localStorage.getItem('claude-ai-flashcards')).toBeNull();
    expect(localStorage.getItem('ai-choice-at')).toBeNull();
  });

  it('records the switch for an empty page id, which saves to the account defaults', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CardOptionsForm
            pageId=""
            isLoggedIn
            onReset={vi.fn()}
            setError={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(await aiCheckbox());

    expect(aiSwitchEvents()).toEqual([
      ['upload_ai_turned_on', { surface: 'card_options' }],
    ]);
    expect(localStorage.getItem('claude-ai-flashcards')).toBe('true');
  });
});

describe('CardOptionsForm AI instruction presets', () => {
  const MCQ_SENTENCE =
    "Write multiple-choice questions. Put the question and all answer options (A, B, C, D) on the front of the card; put only the correct option's letter on the back.";
  const ONE_CARD_SENTENCE =
    'Make a separate card for each list item instead of grouping a list onto one card.';

  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    globalThis.localStorage.clear();
    window.location.hash = '';
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'claude-ai-flashcards',
        'AI flashcards',
        'Write the cards with AI.',
        false
      ),
    ]);
  });

  it('renders the two preset chips inside the AI group', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const group = await screen.findByRole('group', {
      name: 'Quick instructions',
    });
    expect(
      within(group).getByRole('button', { name: 'Multiple choice on front' })
    ).toBeInTheDocument();
    expect(
      within(group).getByRole('button', { name: 'One card per item' })
    ).toBeInTheDocument();
    expect(
      within(group).queryByRole('button', { name: 'Grouped cloze' })
    ).toBeNull();
  });

  it('appends the sentence, persists it, opens the box, and tracks added on first click', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const chip = await screen.findByRole('button', {
      name: 'Multiple choice on front',
    });
    expect(chip).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(chip);

    await waitFor(() => {
      expect(localStorage.getItem('user-instructions')).toContain(MCQ_SENTENCE);
    });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    const summary = screen.getByText(/instructions/i, { selector: 'summary' });
    expect(summary.closest('details')).toHaveAttribute('open');
    expect(mockTrack).toHaveBeenCalledWith('ai_preset_applied', {
      preset: 'mcq_front',
      action: 'added',
      scope: 'default',
    });
  });

  it('removes the exact line and tracks removed on the second click', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const chip = await screen.findByRole('button', {
      name: 'One card per item',
    });

    fireEvent.click(chip);
    await waitFor(() => {
      expect(localStorage.getItem('user-instructions')).toContain(
        ONE_CARD_SENTENCE
      );
    });

    fireEvent.click(chip);
    await waitFor(() => {
      expect(localStorage.getItem('user-instructions')).not.toContain(
        ONE_CARD_SENTENCE
      );
    });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(mockTrack).toHaveBeenLastCalledWith('ai_preset_applied', {
      preset: 'one_card_per_item',
      action: 'removed',
      scope: 'default',
    });
  });

  it('preserves hand-written instructions when a chip is toggled', async () => {
    localStorage.setItem('user-instructions', 'Keep my custom rule.');
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const chip = await screen.findByRole('button', {
      name: 'Multiple choice on front',
    });

    fireEvent.click(chip);
    await waitFor(() => {
      expect(localStorage.getItem('user-instructions')).toBe(
        `Keep my custom rule.\n${MCQ_SENTENCE}`
      );
    });

    fireEvent.click(chip);
    await waitFor(() => {
      expect(localStorage.getItem('user-instructions')).toBe(
        'Keep my custom rule.'
      );
    });
  });

  it('keeps deliberate blank-line spacing when a chip is removed', async () => {
    localStorage.setItem('user-instructions', 'Rule A.\n\n\n\nRule B.');
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const chip = await screen.findByRole('button', {
      name: 'Multiple choice on front',
    });

    fireEvent.click(chip);
    await waitFor(() => {
      expect(localStorage.getItem('user-instructions')).toBe(
        `Rule A.\n\n\n\nRule B.\n${MCQ_SENTENCE}`
      );
    });

    fireEvent.click(chip);
    await waitFor(() => {
      expect(localStorage.getItem('user-instructions')).toBe(
        'Rule A.\n\n\n\nRule B.'
      );
    });
  });

  it('removes only one copy when the sentence is duplicated in the box', async () => {
    localStorage.setItem(
      'user-instructions',
      `${MCQ_SENTENCE}\n${MCQ_SENTENCE}`
    );
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const chip = await screen.findByRole('button', {
      name: 'Multiple choice on front',
    });
    expect(chip).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(chip);
    await waitFor(() => {
      expect(localStorage.getItem('user-instructions')).toBe(MCQ_SENTENCE);
    });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
  });

  it('marks a chip pressed when its sentence is already in the instructions', async () => {
    localStorage.setItem(
      'user-instructions',
      `Something first.\n${ONE_CARD_SENTENCE}`
    );
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const chip = await screen.findByRole('button', {
      name: 'One card per item',
    });
    expect(chip).toHaveAttribute('aria-pressed', 'true');
  });

  it('recomputes aria-pressed live as the instructions box is edited', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const chip = await screen.findByRole('button', {
      name: 'One card per item',
    });
    expect(chip).toHaveAttribute('aria-pressed', 'false');

    const textarea = screen.getByPlaceholderText(
      'e.g. Make a separate card for each list item'
    );
    fireEvent.change(textarea, { target: { value: ONE_CARD_SENTENCE } });
    expect(chip).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(textarea, { target: { value: 'edited away' } });
    expect(chip).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('CardOptionsForm AI instruction presets outside the AI group', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    globalThis.localStorage.clear();
    window.location.hash = '';
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'cloze',
        'Cloze deletion',
        'Turn code spans into cloze deletions.',
        true
      ),
    ]);
  });

  it('does not render the preset chips when the AI group is absent', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    await screen.findByRole('checkbox', { name: 'Cloze deletion' });
    expect(
      screen.queryByRole('group', { name: 'Instruction starting points' })
    ).toBeNull();
  });
});

describe('CardOptionsForm AI instruction presets on a page-scoped view', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    globalThis.localStorage.clear();
    window.location.hash = '';
    mockGetSettings.mockResolvedValue({});
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'claude-ai-flashcards',
        'AI flashcards',
        'Write the cards with AI.',
        false
      ),
    ]);
  });

  function renderScopedPageForm() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CardOptionsForm
            pageId="page-1"
            pageTitle="Pharmacology"
            isLoggedIn
            setError={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  it('does not write to localStorage and tags the event scope:page', async () => {
    renderScopedPageForm();
    const chip = await screen.findByRole('button', {
      name: 'Multiple choice on front',
    });

    fireEvent.click(chip);

    await waitFor(() => {
      expect(chip).toHaveAttribute('aria-pressed', 'true');
    });
    expect(localStorage.getItem('user-instructions')).toBeNull();
    expect(mockTrack).toHaveBeenCalledWith('ai_preset_applied', {
      preset: 'mcq_front',
      action: 'added',
      scope: 'page',
    });
  });
});

describe('CardOptionsForm cherry-pick warning on account defaults', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    setUserLocalsPaying(false);
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'cherry',
        'Cherry-pick using 🍒 emoji',
        'Cherry-pick which toggles become cards.',
        false
      ),
    ]);
  });

  it('warns under the switch once cherry-pick is on in account defaults', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });
    const cherry = await screen.findByRole('checkbox', {
      name: 'Cherry-pick using 🍒 emoji',
    });
    expect(screen.queryByText(CHERRY_DEFAULTS_WARNING)).toBeNull();

    fireEvent.click(cherry);

    expect(
      await screen.findByText(CHERRY_DEFAULTS_WARNING)
    ).toBeInTheDocument();
  });

  it('warns on first render for someone who saved cherry-pick on earlier', async () => {
    localStorage.setItem('cherry', 'true');
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'cherry',
        'Cherry-pick using 🍒 emoji',
        'Cherry-pick which toggles become cards.',
        true
      ),
    ]);
    renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

    expect(
      await screen.findByText(CHERRY_DEFAULTS_WARNING)
    ).toBeInTheDocument();
  });

  it('does not warn in one page settings, which apply to that page only', async () => {
    mockGetSettings.mockResolvedValue({});
    renderPageForm({ setError: vi.fn() });
    const cherry = await screen.findByRole('checkbox', {
      name: 'Cherry-pick using 🍒 emoji',
    });

    fireEvent.click(cherry);

    await waitFor(() => {
      expect(cherry).toBeChecked();
    });
    expect(screen.queryByText(CHERRY_DEFAULTS_WARNING)).toBeNull();
  });
});

describe('CardOptionsForm records when a card style option changes', () => {
  const CHANGED_AT = '1793275200';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-29T12:00:00Z'));
    setUserLocalsPaying(false);
    localStorage.clear();
    mockResetUserCardOptions.mockResolvedValue(undefined);
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'no-underline',
        'Remove underlines',
        'Strip underline formatting from card text.',
        false
      ),
    ]);
    mockGetSettings.mockResolvedValue({});
    mockSaveSettings.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [
      'font size',
      async () =>
        fireEvent.change(await screen.findByLabelText('Font size'), {
          target: { value: '32' },
        }),
    ],
    [
      'text colour',
      async () =>
        fireEvent.click(
          within(
            await screen.findByRole('group', { name: 'Text color' })
          ).getByRole('button', { name: 'Blue' })
        ),
    ],
    [
      'text alignment',
      async () =>
        fireEvent.click(
          within(
            await screen.findByRole('group', { name: 'Text alignment' })
          ).getByRole('button', { name: 'Center' })
        ),
    ],
    [
      'code theme',
      async () =>
        fireEvent.change(await screen.findByLabelText('Code theme'), {
          target: { value: 'dracula' },
        }),
    ],
  ])('stores the time of a %s change', async (_label, change) => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });

    await change();

    expect(localStorage.getItem('style-changed-at')).toBe(CHANGED_AT);
  });

  it('leaves the time alone when the picked style is the current one', async () => {
    localStorage.setItem('text-color', '#1f6feb');
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });

    fireEvent.click(
      within(
        await screen.findByRole('group', { name: 'Text color' })
      ).getByRole('button', { name: 'Blue' })
    );

    expect(localStorage.getItem('style-changed-at')).toBeNull();
  });

  it('leaves the time alone when a non-style option changes', async () => {
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });

    fireEvent.change(
      await screen.findByPlaceholderText('Enter deck name (optional)'),
      { target: { value: 'Pharmacology' } }
    );

    expect(localStorage.getItem('style-changed-at')).toBeNull();
  });

  it('records the time when a reset puts a custom style back to the default', async () => {
    localStorage.setItem('font-size', '32');
    renderForm(false, { onReset: vi.fn(), setError: vi.fn() });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Reset to defaults' })
    );

    await waitFor(() => {
      expect(localStorage.getItem('style-changed-at')).toBe(CHANGED_AT);
    });
    expect(localStorage.getItem('font-size')).toBeNull();
  });

  it('does not re-send the cleared account options after a signed-in reset', async () => {
    cancelPendingSync();
    document.documentElement.dataset.auth = '1';
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }));
    try {
      localStorage.setItem('font-size', '32');
      localStorage.setItem('use-notion-id', 'true');
      renderForm(true, { onReset: vi.fn(), setError: vi.fn() });

      fireEvent.click(
        await screen.findByRole('button', { name: 'Reset to defaults' })
      );
      await waitFor(() => {
        expect(localStorage.getItem('style-changed-at')).toBe(CHANGED_AT);
      });
      await new Promise((resolve) => setTimeout(resolve, 700));

      expect(fetchSpy).not.toHaveBeenCalledWith(
        '/api/users/me/preferences',
        expect.anything()
      );
    } finally {
      fetchSpy.mockRestore();
      delete document.documentElement.dataset.auth;
    }
  });

  it('saves the time with a Notion page style change', async () => {
    renderPageForm({ setError: vi.fn() });

    fireEvent.change(await screen.findByLabelText('Code theme'), {
      target: { value: 'dracula' },
    });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save defaults' })
    );

    await waitFor(() => {
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    });
    expect(mockSaveSettings.mock.calls[0][0].payload).toMatchObject({
      'code-theme': 'dracula',
      'style-changed-at': CHANGED_AT,
    });
    expect(localStorage.getItem('style-changed-at')).toBeNull();
  });

  it('keeps a Notion page time it loaded when another option is saved', async () => {
    mockGetSettings.mockResolvedValue({
      'font-size': '32',
      'style-changed-at': '1793000000',
    });
    renderPageForm({ setError: vi.fn() });

    const saveButton = await makeDirty();
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    });
    expect(mockSaveSettings.mock.calls[0][0].payload).toMatchObject({
      'font-size': '32',
      'style-changed-at': '1793000000',
    });
  });

  it('does not give a Notion page the account-wide time', async () => {
    localStorage.setItem('style-changed-at', '1793000000');
    renderPageForm({ setError: vi.fn() });

    const saveButton = await makeDirty();
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(mockSaveSettings).toHaveBeenCalledTimes(1);
    });
    expect(mockSaveSettings.mock.calls[0][0].payload).not.toHaveProperty(
      'style-changed-at'
    );
  });
});
