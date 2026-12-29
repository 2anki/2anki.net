import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import RulesPage from './RulesPage';
import { CardOptionsForm } from '../../components/CardOptionsForm/CardOptionsForm';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => mockApi,
}));

vi.mock('../../components/CardOptionsForm/CardOptionsForm', () => ({
  CardOptionsForm: vi.fn((_props: unknown, _ref: unknown) => (
    <div data-testid="card-options-form" />
  )),
}));

const mockUseUserLocals = vi.fn(() => ({ data: undefined }) as unknown);
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => mockUseUserLocals(),
}));

function mockPlan(paying: boolean) {
  mockUseUserLocals.mockReturnValue({
    data: { locals: { patreon: false, subscriber: paying } },
  });
}

const mockApi = {
  getRules: vi.fn(),
  getFavorites: vi.fn(),
  deleteRules: vi.fn(),
  deleteSettings: vi.fn(),
  addFavorite: vi.fn(),
  deleteFavorite: vi.fn(),
  saveRules: vi.fn(),
};

function renderPage(id = 'page-abc', search = '', state: unknown = null) {
  return render(
    <HelmetProvider>
      <MemoryRouter
        initialEntries={[{ pathname: `/rules/${id}`, search, state }]}
      >
        <Routes>
          <Route
            path="/rules/:id"
            element={<RulesPage setErrorMessage={vi.fn()} />}
          />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe('RulesPage meta', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getRules.mockResolvedValue(null);
    mockApi.getFavorites.mockResolvedValue([]);
  });

  it('renders a noindex meta tag so bots do not index the parser-rules editor', () => {
    renderPage();
    const meta = document.querySelector('meta[name="robots"]');
    expect(meta).not.toBeNull();
    expect(meta?.getAttribute('content')).toBe('noindex, nofollow');
  });
});

function LandingProbe() {
  const location = useLocation();
  return (
    <div data-testid="landing">{`${location.pathname}${location.search}`}</div>
  );
}

describe('RulesPage back target', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getRules.mockResolvedValue(null);
    mockApi.getFavorites.mockResolvedValue([]);
  });

  function renderWithLanding(returnTo: string) {
    const search = new URLSearchParams({ returnTo }).toString();
    return render(
      <HelmetProvider>
        <MemoryRouter initialEntries={[`/rules/page-abc?${search}`]}>
          <Routes>
            <Route
              path="/rules/:id"
              element={<RulesPage setErrorMessage={vi.fn()} />}
            />
            <Route path="*" element={<LandingProbe />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    );
  }

  it.each(['/preview/deck-1', '/notion?q=Biology+101', '/card-options'])(
    'goes back to the in-app returnTo path %j',
    async (returnTo) => {
      renderWithLanding(returnTo);
      fireEvent.click(await screen.findByRole('button', { name: /back/i }));
      expect(await screen.findByTestId('landing')).toHaveTextContent(returnTo);
    }
  );

  it.each([
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    'https:evil.example',
    'javascript:alert(1)',
    '%2F%2Fevil.example',
    '/\t/evil.example',
    ' /preview/deck-1',
    '/preview/deck-1 ',
    'https://2anki.net@evil.example',
  ])(
    'goes back to /notion instead of an off-site returnTo %j',
    async (hostile) => {
      renderWithLanding(hostile);
      fireEvent.click(await screen.findByRole('button', { name: /back/i }));
      expect(await screen.findByTestId('landing')).toHaveTextContent(
        /^\/notion$/
      );
    }
  );
});

describe('RulesPage page title handoff', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getRules.mockResolvedValue(null);
    mockApi.getFavorites.mockResolvedValue([]);
  });

  function lastFormPageTitle(): unknown {
    const calls = vi.mocked(CardOptionsForm).mock.calls;
    const props = calls.at(-1)?.[0] as { pageTitle?: string | null };
    return props.pageTitle;
  }

  it('hands the card options form no page title when the URL carries none', async () => {
    renderPage('page-abc');
    await waitFor(() =>
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument()
    );

    expect(lastFormPageTitle() ?? null).toBeNull();
  });

  it('hands the card options form the title from navigation state', async () => {
    renderPage('page-abc', '', { pageTitle: 'HTML test' });
    await waitFor(() =>
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument()
    );

    expect(lastFormPageTitle()).toBe('HTML test');
  });

  it('shows the title from navigation state in the heading', async () => {
    renderPage('page-abc', '', { pageTitle: 'HTML test' });

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'Rules for HTML test',
      })
    ).toBeInTheDocument();
  });

  it('falls back to the generic heading on a deep link or new tab with no state', async () => {
    renderPage('page-abc');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rules' })
    ).toBeInTheDocument();
  });

  it('ignores a title left in the URL by an old link', async () => {
    renderPage('page-abc', '?title=HTML%20test');

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Rules' })
    ).toBeInTheDocument();
    expect(lastFormPageTitle() ?? null).toBeNull();
  });

  it('removes a title left in the URL and keeps the other params and the state', async () => {
    render(
      <HelmetProvider>
        <MemoryRouter
          initialEntries={[
            {
              pathname: '/rules/page-abc',
              search: '?title=HTML%20test&returnTo=%2Fnotion',
              state: { pageTitle: 'Kept title' },
            },
          ]}
        >
          <Routes>
            <Route
              path="/rules/:id"
              element={<RulesPage setErrorMessage={vi.fn()} />}
            />
          </Routes>
          <LocationProbe />
        </MemoryRouter>
      </HelmetProvider>
    );

    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId('location-probe').textContent ?? '')
      ).toEqual({
        url: '/rules/page-abc?returnTo=%2Fnotion',
        state: { pageTitle: 'Kept title' },
      })
    );
  });
});

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location-probe">
      {JSON.stringify({
        url: `${location.pathname}${location.search}`,
        state: location.state,
      })}
    </div>
  );
}

describe('RulesPage reset', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getRules.mockResolvedValue(null);
    mockApi.getFavorites.mockResolvedValue([]);
    mockApi.deleteRules.mockResolvedValue(undefined);
    mockApi.deleteSettings.mockResolvedValue(undefined);
  });

  it('shows the Reset to defaults button', async () => {
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Reset to defaults' })
      ).toBeInTheDocument();
    });
  });

  it('calls deleteRules and deleteSettings when Reset to defaults is clicked', async () => {
    renderPage('page-xyz');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Reset to defaults' })
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));

    await waitFor(() => {
      expect(mockApi.deleteRules).toHaveBeenCalledWith('page-xyz');
      expect(mockApi.deleteSettings).toHaveBeenCalledWith('page-xyz');
    });
  });
});

describe('RulesPage deck boundaries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getRules.mockResolvedValue(null);
    mockApi.getFavorites.mockResolvedValue([]);
    mockApi.saveRules.mockResolvedValue(undefined);
  });

  it('renders a Deck boundaries label so users can configure which blocks start a deck', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
  });

  it('persists the deck-types selection when the user clicks Save changes', async () => {
    renderPage('page-deck-select');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'database' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mockApi.saveRules).toHaveBeenCalled();
    });
    const call = mockApi.saveRules.mock.calls[0];
    expect(call[0]).toBe('page-deck-select');
    expect(call[2]).toEqual(['page']);
  });

  it('falls back to the defaults when the user has deselected every deck type', async () => {
    renderPage('page-deck-empty');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'page' }));
    fireEvent.click(screen.getByRole('button', { name: 'database' }));

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mockApi.saveRules).toHaveBeenCalled();
    });
    const call = mockApi.saveRules.mock.calls[0];
    expect(call[2]).toEqual(['page', 'database']);
  });

  it('loads the saved deck-types from a stored rule', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 1,
      object_id: 'page-loaded',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'database',
      owner: 1,
      email_notification: false,
    });
    renderPage('page-loaded');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(mockApi.saveRules).toHaveBeenCalled();
    });
    const call = mockApi.saveRules.mock.calls[0];
    expect(call[2]).toEqual(['database']);
  });

  it('saves only the flashcard types the page offers from a stored rule', async () => {
    mockApi.getRules.mockResolvedValue({
      flashcard_is: 'toggle,Toggles',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page',
      email_notification: false,
    });
    renderPage('page-legacy');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(mockApi.saveRules).toHaveBeenCalled();
    });
    const call = mockApi.saveRules.mock.calls[0];
    expect(call[1]).toEqual(['toggle']);
  });

  it('keeps a stored legacy heading type as the listed heading types', async () => {
    mockApi.getRules.mockResolvedValue({
      flashcard_is: 'toggle,heading',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page',
      email_notification: false,
    });
    renderPage('page-legacy-heading');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(mockApi.saveRules).toHaveBeenCalled();
    });
    const call = mockApi.saveRules.mock.calls[0];
    expect(call[1]).toEqual(['toggle', 'heading_1', 'heading_2', 'heading_3']);
  });
});

describe('RulesPage advanced deck types', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlan(true);
    mockApi.getRules.mockResolvedValue(null);
    mockApi.getFavorites.mockResolvedValue([]);
    mockApi.saveRules.mockResolvedValue(undefined);
  });

  it('keeps the advanced disclosure collapsed by default', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    const summary = screen.getByText('Advanced deck types');
    const details = summary.closest('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
  });

  it('opens the disclosure on load when a saved advanced type is present', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 2,
      object_id: 'page-advanced',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page,database,toggle',
      owner: 1,
      email_notification: false,
    });
    renderPage('page-advanced');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    const details = screen.getByText('Advanced deck types').closest('details');
    expect(details).toHaveAttribute('open');
    expect(screen.getByRole('button', { name: 'Toggle' })).toBeInTheDocument();
  });

  it('does not offer columns as a deck type', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 4,
      object_id: 'page-advanced-columns',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page,database,toggle',
      owner: 1,
      email_notification: false,
    });
    renderPage('page-advanced-columns');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Toggle' })
      ).toBeInTheDocument();
    });
    const details = screen
      .getByText('Advanced deck types')
      .closest('details') as HTMLElement;
    expect(
      within(details).queryByRole('button', { name: 'Columns' })
    ).not.toBeInTheDocument();
  });

  it('adds an advanced block type to deck_is when its chip is toggled', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 3,
      object_id: 'page-advanced-toggle',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page,database,toggle',
      owner: 1,
      email_notification: false,
    });
    renderPage('page-advanced-toggle');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Heading 1' })
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Heading 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mockApi.saveRules).toHaveBeenCalled();
    });
    const call = mockApi.saveRules.mock.calls[0];
    expect(call[2]).toEqual(['page', 'database', 'toggle', 'heading_1']);
  });

  it('hides the re-split warning when no advanced type is selected', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    expect(screen.queryByText(/re-split this page/i)).toBeNull();
  });

  it('shows the re-split warning when a saved advanced type is present', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 4,
      object_id: 'page-warn',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page,database,toggle',
      owner: 1,
      email_notification: false,
    });
    renderPage('page-warn');
    await waitFor(() => {
      expect(screen.getByText(/re-split this page/i)).toBeInTheDocument();
    });
  });

  it('shows the re-split warning after a user turns on an advanced type', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 5,
      object_id: 'page-warn-toggle',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page,database,toggle',
      owner: 1,
      email_notification: false,
    });
    renderPage('page-warn-toggle');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Toggle' })
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Toggle' }));
    await waitFor(() => {
      expect(screen.queryByText(/re-split this page/i)).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Quote' }));
    await waitFor(() => {
      expect(screen.getByText(/re-split this page/i)).toBeInTheDocument();
    });
  });
});

describe('RulesPage plan-aware deck split note', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getRules.mockResolvedValue({
      id: 9,
      object_id: 'page-plan',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page,database,toggle',
      owner: 1,
      email_notification: false,
    });
    mockApi.getFavorites.mockResolvedValue([]);
  });

  it('tells a free user the deck split needs a paid plan instead of warning about a re-split', async () => {
    mockPlan(false);
    renderPage('page-plan');
    await waitFor(() => {
      expect(
        screen.getByText(/stay as cards in the page's deck/i)
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/re-split this page/i)).toBeNull();
  });

  it('keeps the accurate re-split warning for a paying user', async () => {
    mockPlan(true);
    renderPage('page-plan');
    await waitFor(() => {
      expect(screen.getByText(/re-split this page/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/needs a paid plan/i)).toBeNull();
  });

  it('shows the free-plan note in the sub-decks section when a heading sub-deck is chosen', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 10,
      object_id: 'page-subdeck',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page,heading_1',
      tags_is: 'strikethrough',
      deck_is: 'page,database',
      owner: 1,
      email_notification: false,
    });
    mockPlan(false);
    renderPage('page-subdeck');
    await waitFor(() => {
      expect(
        screen.getByText(/stay as cards in the page's deck/i)
      ).toBeInTheDocument();
    });
  });

  it('does not show the free-plan sub-deck note when only child pages are chosen', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 11,
      object_id: 'page-childpage',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page,database',
      owner: 1,
      email_notification: false,
    });
    mockPlan(false);
    renderPage('page-childpage');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    expect(screen.queryByText(/needs a paid plan/i)).toBeNull();
  });

  it('states that the rules apply to Notion-connected pages only', async () => {
    mockPlan(true);
    renderPage('page-plan');
    await waitFor(() => {
      expect(
        screen.getByText(/apply to Notion-connected pages/i)
      ).toBeInTheDocument();
    });
  });

  it('links the Notion-only note to the upload page options', async () => {
    mockPlan(true);
    renderPage('page-plan');
    const link = await screen.findByRole('link', {
      name: /upload page options/i,
    });
    expect(link).toHaveAttribute('href', '/upload/');
  });

  it('does not show the plan note for child_database alone, which is not plan-gated', async () => {
    mockApi.getRules.mockResolvedValue({
      id: 12,
      object_id: 'page-childdb',
      flashcard_is: 'toggle',
      sub_deck_is: 'child_page',
      tags_is: 'strikethrough',
      deck_is: 'page,database,child_database',
      owner: 1,
      email_notification: false,
    });
    mockPlan(false);
    renderPage('page-childdb');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    expect(screen.queryByText(/needs a paid plan/i)).toBeNull();
  });

  it('renders no plan note until the user plan has loaded', async () => {
    mockUseUserLocals.mockReturnValue({ data: undefined });
    renderPage('page-plan');
    await waitFor(() => {
      expect(screen.getByText('Deck boundaries')).toBeInTheDocument();
    });
    expect(screen.queryByText(/needs a paid plan/i)).toBeNull();
    expect(screen.queryByText(/re-split this page/i)).toBeNull();
  });
});
