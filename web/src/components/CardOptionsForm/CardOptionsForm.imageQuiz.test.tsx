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

describe('CardOptionsForm image quiz option', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOption(
        'image-quiz-html-to-anki',
        'Convert image quiz HTML to Anki cards',
        'server description',
        false
      ),
    ]);
    mockUseUserLocals.mockReturnValue({
      data: { locals: { patreon: true, subscriber: true } },
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    });
    localStorage.clear();
    await i18n.changeLanguage('en');
  });

  it('says AI reads the quiz images you upload and names Anthropic API, without OCR', async () => {
    renderForm();

    const hint = await screen.findByRole('button', {
      name: "AI reads the text in quiz images you upload (PNG, JPEG or GIF) and turns each question and answer into a card. Turning this on sends every image in your upload to Anthropic's API to write the questions.",
    });

    expect(hint.getAttribute('aria-label')).not.toMatch(/\bOCR\b/i);
  });
});
