import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n from '../../lib/i18n';
import deCardOptions from '../../lib/i18n/locales/de/cardoptions.json';
import CardOption from '../../lib/data_layer/model/CardOption';
import { CardOptionsForm, CardOptionsFormHandle } from './CardOptionsForm';

const mockGetSettingsCardOptions = vi.fn();
const mockUseUserLocals = vi.fn();
const mockSaveSettings = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    resetUserCardOptions: vi.fn().mockResolvedValue(undefined),
    deleteSettings: vi.fn().mockResolvedValue(undefined),
    saveSettings: (...args: unknown[]) => mockSaveSettings(...args),
    getSettings: vi.fn().mockResolvedValue(null),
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

function renderForm() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CardOptionsForm pageId={null} isLoggedIn setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('CardOptionsForm in German', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockGetSettingsCardOptions.mockResolvedValue([]);
    mockUseUserLocals.mockReturnValue({
      data: { locals: { patreon: false, subscriber: false } },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    localStorage.clear();
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('translates section headings and the deck name field', async () => {
    renderForm();
    expect(await screen.findByText('Stapel & Struktur')).toBeInTheDocument();
    expect(screen.getByText('Stapelname')).toBeInTheDocument();
    expect(screen.getByText('Vorlagen')).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText('Stapelnamen eingeben (optional)')
    ).toBeInTheDocument();
  });

  it('shows the translated label and description for an option key with a translation', async () => {
    i18n.addResourceBundle(
      'de',
      'cardoptions',
      {
        options: {
          'wiring-check-option': {
            label: 'Übersetztes Etikett',
            description: 'Übersetzte Beschreibung',
          },
        },
      },
      true,
      true
    );
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOption(
        'wiring-check-option',
        'Server English label',
        'Server English description'
      ),
    ]);
    renderForm();

    expect(await screen.findByText('Übersetztes Etikett')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Übersetzte Beschreibung' })
    ).toBeInTheDocument();
    expect(screen.queryByText('Server English label')).not.toBeInTheDocument();
  });

  it('renders the shipped German text for a real option instead of the English server text', async () => {
    const english = {
      label: 'Add Notion link',
      description: 'Add a link back to the Notion page on each card.',
    };
    const german = deCardOptions.options['add-notion-link'];
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOption('add-notion-link', english.label, english.description),
    ]);
    renderForm();

    expect(await screen.findByText(german.label)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: german.description })
    ).toBeInTheDocument();
    expect(german.label).not.toBe(english.label);
    expect(screen.queryByText(english.label)).not.toBeInTheDocument();
  });

  it('falls back to the server text for an option key with no translation', async () => {
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOption(
        'untranslated-option',
        'Server English label',
        'Server English description'
      ),
    ]);
    renderForm();

    expect(await screen.findByText('Server English label')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Server English description' })
    ).toBeInTheDocument();
  });

  it('translates the section tags row that sits outside the checkbox list', async () => {
    i18n.addResourceBundle(
      'de',
      'cardoptions',
      {
        options: {
          cherry: {
            label: 'Kirsche Test',
            description: 'Kirsche Beschreibung',
          },
          'section-tags': {
            label: 'Abschnitts-Tags Test',
            description: 'Abschnitts-Tags Beschreibung',
          },
        },
      },
      true,
      true
    );
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOption('cherry', 'Cherry-pick', 'Cherry description'),
      new CardOption(
        'section-tags',
        'Section tags',
        'Section tags description'
      ),
    ]);
    renderForm();

    expect(
      (await screen.findAllByText('Abschnitts-Tags Test')).length
    ).toBeGreaterThan(0);
    expect(screen.queryByText('Section tags')).not.toBeInTheDocument();
  });
});

describe('CardOptionsForm in Japanese', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOption('cloze', 'Cloze deletion', 'Cloze description', true),
    ]);
    mockUseUserLocals.mockReturnValue({
      data: { locals: { patreon: false, subscriber: false } },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    localStorage.clear();
    await i18n.changeLanguage('ja');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  function optionsOf(select: HTMLElement) {
    return Array.from(select.querySelectorAll('option')).map((option) => ({
      label: option.textContent,
      value: option.value,
    }));
  }

  it('lists the read-aloud languages in Japanese with the stored voice codes unchanged', async () => {
    renderForm();
    const select = await screen.findByRole('combobox', { name: '言語' });

    expect(optionsOf(select)).toEqual([
      { label: '読み上げない', value: '' },
      { label: '英語（米国）', value: 'en_US' },
      { label: 'スペイン語（スペイン）', value: 'es_ES' },
      { label: 'フランス語（フランス）', value: 'fr_FR' },
      { label: 'ドイツ語', value: 'de_DE' },
      { label: '日本語', value: 'ja_JP' },
      { label: '標準中国語（簡体字）', value: 'zh_CN' },
      { label: 'ポルトガル語（ブラジル）', value: 'pt_BR' },
    ]);
  });

  it('lists the multiple-choice read-aloud languages in Japanese', async () => {
    localStorage.setItem('mcq-enabled', 'true');
    renderForm();
    const select = await screen.findByRole('combobox', { name: '質問' });

    expect(optionsOf(select).map((option) => option.label)).toEqual([
      '読み上げない',
      '英語（米国）',
      'スペイン語（スペイン）',
      'フランス語（フランス）',
      'ドイツ語',
      '日本語',
      '標準中国語（簡体字）',
      'ポルトガル語（ブラジル）',
    ]);
  });

  it('saves the same voice code when a Japanese language name is picked', async () => {
    renderForm();
    const select = await screen.findByRole('combobox', { name: '言語' });
    const japanese = screen.getByRole<HTMLOptionElement>('option', {
      name: '日本語',
    });

    fireEvent.change(select, { target: { value: japanese.value } });

    await waitFor(() => {
      expect(localStorage.getItem('tts-manual-lang')).toBe('ja_JP');
    });
  });

  it('names the text colours in Japanese and saves the same hex', async () => {
    renderForm();
    const colours = await screen.findByRole('group', { name: '文字色' });
    const names = Array.from(colours.querySelectorAll('button')).map(
      (button) => button.textContent
    );

    expect(names).toEqual([
      'デフォルト',
      '青',
      '緑',
      '赤',
      '琥珀色',
      '紫',
      '青緑',
      'ピンク',
    ]);

    fireEvent.click(screen.getByRole('button', { name: '青' }));

    await waitFor(() => {
      expect(localStorage.getItem('text-color')).toBe('#1f6feb');
    });
  });

  it('names the text alignments in Japanese and saves the same value', async () => {
    renderForm();
    const alignments = await screen.findByRole('group', { name: '文字の配置' });
    const names = Array.from(alignments.querySelectorAll('button')).map(
      (button) => button.textContent
    );

    expect(names).toEqual(['デフォルト', '左', '中央', '右']);

    fireEvent.click(screen.getByRole('button', { name: '左' }));

    await waitFor(() => {
      expect(localStorage.getItem('text-align')).toBe('left');
    });
  });

  it('saves the same voice code, hex and alignment for a Notion page', async () => {
    mockSaveSettings.mockResolvedValue(undefined);
    const formRef = createRef<CardOptionsFormHandle>();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CardOptionsForm
            ref={formRef}
            pageId="notion-page-id"
            pageTitle="A Notion page"
            isLoggedIn
            setError={vi.fn()}
            hideActions
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const select = await screen.findByRole('combobox', { name: '言語' });
    const japanese = screen.getByRole<HTMLOptionElement>('option', {
      name: '日本語',
    });
    fireEvent.change(select, { target: { value: japanese.value } });
    fireEvent.click(screen.getByRole('button', { name: '青' }));
    fireEvent.click(screen.getByRole('button', { name: '左' }));

    await formRef.current?.save();

    expect(mockSaveSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        object_id: 'notion-page-id',
        payload: expect.objectContaining({
          'tts-manual-lang': 'ja_JP',
          'text-color': '#1f6feb',
          'text-align': 'left',
        }),
      })
    );
  });

  it.each([
    ['a paying subscriber', { patreon: false, subscriber: true }],
    ['a lifetime member', { patreon: true, subscriber: false }],
  ])('shows the same Japanese labels to %s', async (_who, locals) => {
    mockUseUserLocals.mockReturnValue({
      data: { locals },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    renderForm();

    expect(
      await screen.findByRole('option', { name: '日本語' })
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '青' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '左' })).toBeInTheDocument();
  });
});
