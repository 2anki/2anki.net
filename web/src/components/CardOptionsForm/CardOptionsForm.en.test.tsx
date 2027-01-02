import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n from '../../lib/i18n';
import CardOption from '../../lib/data_layer/model/CardOption';
import { CardOptionsForm } from './CardOptionsForm';

const mockGetSettingsCardOptions = vi.fn();
const mockUseUserLocals = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    resetUserCardOptions: vi.fn().mockResolvedValue(undefined),
    deleteSettings: vi.fn().mockResolvedValue(undefined),
    saveSettings: vi.fn().mockResolvedValue(undefined),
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

function optionsOf(select: HTMLElement) {
  return Array.from(select.querySelectorAll('option')).map((option) => ({
    label: option.textContent,
    value: option.value,
  }));
}

const ENGLISH_VOICES = [
  { label: "Don't speak", value: '' },
  { label: 'English (US)', value: 'en_US' },
  { label: 'Spanish (Spain)', value: 'es_ES' },
  { label: 'French (France)', value: 'fr_FR' },
  { label: 'German', value: 'de_DE' },
  { label: 'Japanese', value: 'ja_JP' },
  { label: 'Mandarin (Simplified)', value: 'zh_CN' },
  { label: 'Portuguese (Brazil)', value: 'pt_BR' },
];

describe('CardOptionsForm in English', () => {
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
    await i18n.changeLanguage('en');
  });

  it('lists the read-aloud languages in English with the stored voice codes unchanged', async () => {
    renderForm();
    const select = await screen.findByRole('combobox', { name: 'Language' });

    expect(optionsOf(select)).toEqual(ENGLISH_VOICES);
  });

  it('lists the multiple-choice read-aloud languages in English with the stored voice codes unchanged', async () => {
    localStorage.setItem('mcq-enabled', 'true');
    renderForm();
    const select = await screen.findByRole('combobox', { name: 'Question' });

    expect(optionsOf(select)).toEqual(ENGLISH_VOICES);
  });
});

describe('CardOptionsForm image quiz option names the chosen AI provider', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOption(
        'image-quiz-html-to-anki',
        'Convert image quiz HTML to Anki cards',
        'Server description',
        false
      ),
    ]);
    localStorage.clear();
    await i18n.changeLanguage('en');
  });

  it.each([
    ['no choice', 'Anthropic', null],
    ['Anthropic chosen', 'Anthropic', 'anthropic'],
    ['OpenAI chosen', 'OpenAI', 'openai'],
  ])('with %s, says the images go to %s', async (_label, company, chosen) => {
    mockUseUserLocals.mockReturnValue({
      data: {
        locals: { patreon: false, subscriber: true },
        aiProviders: { offered: ['anthropic', 'openai'], chosen },
      },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    renderForm();

    expect(
      await screen.findByRole('button', {
        name: `AI reads the text in quiz images you upload (PNG, JPEG or GIF) and turns each question and answer into a card. Turning this on sends every image in your upload to ${company}'s API to write the questions.`,
      })
    ).toBeInTheDocument();
  });
});
