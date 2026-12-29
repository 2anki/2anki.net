import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { CardOptionsForm } from './CardOptionsForm';
import CardOptionModel from '../../lib/data_layer/model/CardOption';

const mockGetSettingsCardOptions = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    resetUserCardOptions: vi.fn().mockResolvedValue(undefined),
    deleteSettings: vi.fn().mockResolvedValue(undefined),
    saveSettings: vi.fn().mockResolvedValue(undefined),
    getSettings: vi.fn().mockResolvedValue({}),
  }),
}));

vi.mock('../../lib/backend/getSettingsCardOptions', () => ({
  getSettingsCardOptions: () => mockGetSettingsCardOptions(),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: { locals: { patreon: false, subscriber: false } },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('../../lib/backend/templates', () => ({
  getUserTemplates: vi.fn().mockResolvedValue({ templates: [], hiddenIds: [] }),
  getOfficialNoteTypes: vi.fn().mockResolvedValue([]),
  getDefaultNoteTypes: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

describe('page pairs choice on a single Notion page', () => {
  beforeEach(() => {
    localStorage.clear();
    mockGetSettingsCardOptions.mockResolvedValue([
      new CardOptionModel(
        'pdf-page-pairs',
        'Two pages make one card',
        'Pair PDF pages.',
        false
      ),
    ]);
  });

  it('does not mark page pairs as chosen when the toggle changes on a Notion page', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CardOptionsForm
            pageId="page-1"
            pageTitle="A Notion page"
            isLoggedIn
            setError={vi.fn()}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );

    fireEvent.click(
      await screen.findByRole('checkbox', { name: 'Two pages make one card' })
    );

    expect(localStorage.getItem('pdf-page-pairs-chosen')).toBeNull();
  });
});
