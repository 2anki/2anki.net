import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import CardOptionsPage from './CardOptionsPage';
import { useUserLocals } from '../../lib/hooks/useUserLocals';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => mockApi,
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

const mockUseUserLocals = vi.mocked(useUserLocals);

function setLoggedIn(loggedIn: boolean) {
  mockUseUserLocals.mockReturnValue({
    data: loggedIn
      ? ({ user: { id: 42 } } as never)
      : ({ user: { email_verified: false }, locals: {} } as never),
    isLoading: false,
    error: null,
    isError: false,
    refetch: vi.fn(),
  });
}

function setSessionLoading() {
  mockUseUserLocals.mockReturnValue({
    data: undefined,
    isLoading: true,
    error: null,
    isError: false,
    refetch: vi.fn(),
  });
}

const cardOptionsFormProps = vi.fn();
vi.mock('../../components/CardOptionsForm/CardOptionsForm', () => ({
  CardOptionsForm: (props: Record<string, unknown>) => {
    cardOptionsFormProps(props);
    return <div data-testid="card-options-form" />;
  },
}));

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );
  return { ...actual, useNavigate: () => mockNavigate };
});

const mockApi = {
  listSettings: vi.fn(),
  deleteSettings: vi.fn(),
  deleteRules: vi.fn(),
  deleteAllUserSettings: vi.fn(),
};

function renderPage(search = '', state: unknown = null) {
  return render(
    <MemoryRouter
      initialEntries={[{ pathname: '/card-options', search, state }]}
    >
      <CardOptionsPage setErrorMessage={vi.fn()} />
    </MemoryRouter>
  );
}

function RulesProbe() {
  const location = useLocation();
  return (
    <div data-testid="rules-probe">
      {JSON.stringify({
        path: `${location.pathname}${location.search}`,
        state: location.state,
      })}
    </div>
  );
}

function renderPageWithRulesRoute() {
  return render(
    <MemoryRouter initialEntries={['/card-options']}>
      <Routes>
        <Route
          path="/card-options"
          element={<CardOptionsPage setErrorMessage={vi.fn()} />}
        />
        <Route path="/rules/:id" element={<RulesProbe />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('CardOptionsPage per-page list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cardOptionsFormProps.mockClear();
    mockNavigate.mockClear();
    setLoggedIn(true);
    mockApi.listSettings.mockResolvedValue({ items: [] });
    mockApi.deleteSettings.mockResolvedValue(undefined);
    mockApi.deleteRules.mockResolvedValue(undefined);
    mockApi.deleteAllUserSettings.mockResolvedValue(undefined);
  });

  it('hides the pages section on the default view when no pages have custom options', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument();
    });
    expect(
      screen.queryByText('Pages with custom settings')
    ).not.toBeInTheDocument();
  });

  it('renders the form and a device-local notice for anonymous users', async () => {
    setLoggedIn(false);
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Your settings are saved on this device/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?redirect=/card-options'
    );
    expect(cardOptionsFormProps).toHaveBeenCalledWith(
      expect.objectContaining({ isLoggedIn: false })
    );
  });

  it('offers no sign-in while the session is still loading', async () => {
    setSessionLoading();
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/Your settings are saved on this device/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Sign in' })
    ).not.toBeInTheDocument();
  });

  it('omits the device-local notice for logged-in users', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/Your settings are saved on this device/i)
    ).not.toBeInTheDocument();
    expect(cardOptionsFormProps).toHaveBeenCalledWith(
      expect.objectContaining({ isLoggedIn: true })
    );
  });

  it('offers a signed-out visitor arriving from /notion the sign-in prompt', async () => {
    setLoggedIn(false);
    renderPage('?returnTo=/notion');
    await waitFor(() => {
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument();
    });
    expect(
      screen.getByText(/Your settings are saved on this device/i)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/login?redirect=/card-options'
    );
  });

  it('offers a signed-in user arriving from /notion no sign-in prompt', async () => {
    renderPage('?returnTo=/notion');
    await waitFor(() => {
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/Your settings are saved on this device/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Sign in' })
    ).not.toBeInTheDocument();
  });

  it('offers a signed-out visitor viewing a specific page no sign-in prompt', async () => {
    setLoggedIn(false);
    renderPage('?pageId=abc-123');
    await waitFor(() => {
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/Your settings are saved on this device/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Sign in' })
    ).not.toBeInTheDocument();
  });

  it('shows the pages section with empty state when arriving from /notion', async () => {
    renderPage('?returnTo=/notion');
    await waitFor(() => {
      expect(
        screen.getByText('Pages with custom settings')
      ).toBeInTheDocument();
      expect(
        screen.getByText(/When you save options for a specific Notion page/i)
      ).toBeInTheDocument();
    });
  });

  it('shows the pages section when there are saved per-page items even without /notion referrer', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [{ pageId: 'abc-123', title: 'Page A', updatedAt: null }],
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByText('Pages with custom settings')
      ).toBeInTheDocument();
    });
  });

  it('omits the Notion-specific subtitle line when not coming from /notion', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('card-options-form')).toBeInTheDocument();
    });
    expect(
      screen.queryByText(/To adjust settings for a single Notion page/i)
    ).not.toBeInTheDocument();
  });

  it('includes the Notion-specific subtitle line when coming from /notion', async () => {
    renderPage('?returnTo=/notion');
    await waitFor(() => {
      expect(
        screen.getByText(/To adjust settings for a single Notion page/i)
      ).toBeInTheDocument();
    });
  });

  it('renders a row for each saved per-page override linking to rules page', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [
        {
          pageId: 'abc-123',
          title: null,
          updatedAt: '2026-01-15T10:00:00.000Z',
        },
        { pageId: 'def-456', title: null, updatedAt: null },
      ],
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen
          .getAllByRole('link', {
            name: 'Edit settings',
            description: /Untitled page/,
          })
          .map((link) => link.getAttribute('href'))
      ).toEqual([
        '/rules/abc-123?returnTo=/card-options',
        '/rules/def-456?returnTo=/card-options',
      ]);
    });
  });

  it('links a titled row to its rules page without the title in the URL', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [
        { pageId: 'abc-123', title: 'Organic Chemistry', updatedAt: null },
      ],
    });
    renderPage();

    expect(
      await screen.findByRole('link', {
        name: 'Edit settings',
        description: 'Organic Chemistry',
      })
    ).toHaveAttribute('href', '/rules/abc-123?returnTo=/card-options');
  });

  it('hands the row title to the rules page through navigation state', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [
        { pageId: 'abc-123', title: 'Organic Chemistry', updatedAt: null },
      ],
    });
    renderPageWithRulesRoute();

    fireEvent.click(
      await screen.findByRole('link', {
        name: 'Edit settings',
        description: 'Organic Chemistry',
      })
    );

    expect(
      JSON.parse(screen.getByTestId('rules-probe').textContent ?? '')
    ).toEqual({
      path: '/rules/abc-123?returnTo=/card-options',
      state: { pageTitle: 'Organic Chemistry' },
    });
  });

  it('shows the page title from navigation state when editing one page', async () => {
    renderPage('?pageId=abc-123', { pageTitle: 'Organic Chemistry' });

    expect(
      await screen.findByText(/Custom options for Organic Chemistry\./)
    ).toBeInTheDocument();
    expect(cardOptionsFormProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ pageTitle: 'Organic Chemistry' })
    );
  });

  it('falls back to "this page" on a deep link or new tab with no state', async () => {
    renderPage('?pageId=abc-123&title=Organic%20Chemistry');

    expect(
      await screen.findByText(/Custom options for this page\./)
    ).toBeInTheDocument();
    expect(cardOptionsFormProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ pageTitle: null })
    );
  });

  it('removes a title left in the URL and keeps pageId, returnTo and the state', async () => {
    renderPage('?pageId=p&title=Organic%20Chemistry&returnTo=%2Fnotion', {
      pageTitle: 'Kept title',
    });

    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith(
        {
          pathname: '/card-options',
          search: '?pageId=p&returnTo=%2Fnotion',
          hash: '',
        },
        { replace: true, state: { pageTitle: 'Kept title' } }
      )
    );
  });

  it('does not render the pages section when viewing a specific page', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [{ pageId: 'abc-123', title: null, updatedAt: null }],
    });
    renderPage('?pageId=abc-123');
    await waitFor(() => {
      expect(
        screen.queryByText('Pages with custom settings')
      ).not.toBeInTheDocument();
    });
  });

  it('renders a Reset button for each saved page row', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [
        {
          pageId: 'abc-123',
          title: 'Organic Chemistry',
          updatedAt: '2026-01-15T10:00:00.000Z',
        },
      ],
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole('button', {
          name: 'Reset to defaults',
          description: 'Organic Chemistry',
        })
      ).toBeInTheDocument();
    });
  });

  it('removes the row from the list after a successful row reset', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [
        {
          pageId: 'abc-123',
          title: 'Organic Chemistry',
          updatedAt: '2026-01-15T10:00:00.000Z',
        },
      ],
    });
    renderPage();
    const resetButton = await screen.findByRole('button', {
      name: 'Reset to defaults',
      description: 'Organic Chemistry',
    });
    fireEvent.click(resetButton);
    await waitFor(() => {
      expect(screen.queryByText('Organic Chemistry')).not.toBeInTheDocument();
    });
  });

  it('shows error strip when row reset fails', async () => {
    mockApi.deleteSettings.mockRejectedValue(new Error('network'));
    mockApi.listSettings.mockResolvedValue({
      items: [{ pageId: 'abc-123', title: 'Page A', updatedAt: null }],
    });
    renderPage();
    const resetButton = await screen.findByRole('button', {
      name: 'Reset to defaults',
      description: 'Page A',
    });
    fireEvent.click(resetButton);
    await waitFor(() => {
      expect(
        screen.getByText("Couldn't reset. Try again.")
      ).toBeInTheDocument();
    });
  });

  it('hides bulk reset button when list is empty', async () => {
    renderPage();
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: /Reset all to defaults/i })
      ).not.toBeInTheDocument();
    });
  });

  it('shows bulk reset button when list has items', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [
        { pageId: 'abc-123', title: 'Page A', updatedAt: null },
        { pageId: 'def-456', title: 'Page B', updatedAt: null },
      ],
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: /Reset all to defaults/i })
      ).toBeInTheDocument();
    });
  });

  it('opens confirm dialog with count on bulk reset click', async () => {
    mockApi.listSettings.mockResolvedValue({
      items: [
        { pageId: 'abc-123', title: 'Page A', updatedAt: null },
        { pageId: 'def-456', title: 'Page B', updatedAt: null },
      ],
    });
    renderPage();
    const bulkButton = await screen.findByRole('button', {
      name: /Reset all to defaults/i,
    });
    fireEvent.click(bulkButton);
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Reset 2 pages' })
      ).toBeInTheDocument();
    });
  });

  it('calls deleteAllUserSettings and refreshes list on bulk confirm', async () => {
    mockApi.listSettings
      .mockResolvedValueOnce({
        items: [{ pageId: 'abc-123', title: 'Page A', updatedAt: null }],
      })
      .mockResolvedValueOnce({ items: [] });

    renderPage();
    const bulkButton = await screen.findByRole('button', {
      name: /Reset all to defaults/i,
    });
    fireEvent.click(bulkButton);
    const confirmButton = await screen.findByRole('button', {
      name: 'Reset 1 page',
    });
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(mockApi.deleteAllUserSettings).toHaveBeenCalledTimes(1);
      expect(mockApi.listSettings).toHaveBeenCalledTimes(2);
    });
  });

  it('wires onSaved to return to /upload when arriving with ?returnTo=/upload', async () => {
    renderPage('?returnTo=/upload');
    await screen.findByTestId('card-options-form');
    const props = cardOptionsFormProps.mock.calls.at(-1)?.[0] as {
      onSaved?: () => void;
    };
    expect(props.onSaved).toBeDefined();
    props.onSaved!();
    expect(mockNavigate).toHaveBeenCalledWith('/upload');
  });

  it.each([
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    'https:evil.example',
    'javascript:alert(1)',
    '%2F%2Fevil.example',
    '/\t/evil.example',
    ' /upload',
    '/upload ',
    'https://2anki.net@evil.example',
  ])(
    'returns to /upload/ instead of an off-site returnTo %j',
    async (hostile) => {
      renderPage(`?${new URLSearchParams({ returnTo: hostile }).toString()}`);
      await screen.findByTestId('card-options-form');
      const props = cardOptionsFormProps.mock.calls.at(-1)?.[0] as {
        onSaved?: () => void;
      };
      props.onSaved!();
      expect(mockNavigate).toHaveBeenCalledWith('/upload/');
    }
  );

  it.each(['/downloads', '/notion?q=Biology+101', '/search?q=a%20b'])(
    'returns to the in-app returnTo path %j after saving',
    async (returnTo) => {
      renderPage(`?${new URLSearchParams({ returnTo }).toString()}`);
      await screen.findByTestId('card-options-form');
      const props = cardOptionsFormProps.mock.calls.at(-1)?.[0] as {
        onSaved?: () => void;
      };
      props.onSaved!();
      expect(mockNavigate).toHaveBeenCalledWith(returnTo);
    }
  );

  it('leaves onSaved undefined for direct nav to /card-options', async () => {
    renderPage();
    await screen.findByTestId('card-options-form');
    const props = cardOptionsFormProps.mock.calls.at(-1)?.[0] as {
      onSaved?: () => void;
    };
    expect(props.onSaved).toBeUndefined();
  });

  it('keeps onSaved wired when viewing a specific page', async () => {
    renderPage('?pageId=abc-123');
    await screen.findByTestId('card-options-form');
    const props = cardOptionsFormProps.mock.calls.at(-1)?.[0] as {
      onSaved?: () => void;
    };
    expect(props.onSaved).toBeDefined();
    props.onSaved!();
    expect(mockNavigate).toHaveBeenCalledWith('/upload/');
  });

  it('shows error strip when bulk reset fails', async () => {
    mockApi.deleteAllUserSettings.mockRejectedValue(new Error('server error'));
    mockApi.listSettings.mockResolvedValue({
      items: [{ pageId: 'abc-123', title: 'Page A', updatedAt: null }],
    });
    renderPage();
    const bulkButton = await screen.findByRole('button', {
      name: /Reset all to defaults/i,
    });
    fireEvent.click(bulkButton);
    const confirmButton = await screen.findByRole('button', {
      name: 'Reset 1 page',
    });
    fireEvent.click(confirmButton);
    await waitFor(() => {
      expect(
        screen.getByText(
          "Couldn't reset all pages. Some may have been reset. Refresh to check."
        )
      ).toBeInTheDocument();
    });
  });
});

describe('CardOptionsPage keeps Notion page titles out of Hotjar-recorded attributes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLoggedIn(true);
    mockApi.listSettings.mockResolvedValue({
      items: [
        { pageId: 'page-a', title: 'Qzx synthetic page one', updatedAt: null },
        { pageId: 'page-b', title: 'Qzx synthetic page two', updatedAt: null },
      ],
    });
  });

  it.each([
    ['signed in', true],
    ['signed out', false],
  ])(
    'puts no page title in an aria-label, title, alt or placeholder, %s',
    async (_session, loggedIn) => {
      setLoggedIn(loggedIn);
      renderPage();
      await screen.findByText('Qzx synthetic page one');

      expect(
        document.querySelectorAll(
          ['aria-label', 'title', 'alt', 'placeholder']
            .map((attribute) => `[${attribute}*="Qzx synthetic"]`)
            .join(', ')
        )
      ).toHaveLength(0);
    }
  );

  it.each([
    ['link', 'Edit settings', 'Qzx synthetic page one'],
    ['button', 'Reset to defaults', 'Qzx synthetic page one'],
    ['link', 'Open in Notion', 'Qzx synthetic page one'],
    ['link', 'Edit settings', 'Qzx synthetic page two'],
    ['button', 'Reset to defaults', 'Qzx synthetic page two'],
    ['link', 'Open in Notion', 'Qzx synthetic page two'],
  ])(
    'describes the %s "%s" with its page title, %s',
    async (role: string, name: string, title: string) => {
      renderPage();
      await screen.findByText(title);

      expect(
        screen.getByRole(role, { name, description: title })
      ).toBeInTheDocument();
    }
  );

  it('keeps each visible page title in the list inside a Hotjar-suppressed element', async () => {
    renderPage();

    expect(
      (await screen.findByText('Qzx synthetic page one')).closest(
        '[data-hj-suppress]'
      )
    ).not.toBeNull();
    expect(
      screen.getByText('Qzx synthetic page two').closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('keeps the page title in the one-page subtitle inside a Hotjar-suppressed element', async () => {
    renderPage('?pageId=page-a', { pageTitle: 'Qzx synthetic page one' });

    expect(
      (
        await screen.findByText(/Custom options for Qzx synthetic page one/)
      ).closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('builds the description id from the page id, never the title', async () => {
    renderPage();
    await screen.findByText('Qzx synthetic page one');

    const descriptionIds = Array.from(
      document.querySelectorAll('[aria-describedby]'),
      (element) => element.getAttribute('aria-describedby') ?? ''
    );
    expect(descriptionIds).toContain('card-options-page-title-page-a');
    expect(descriptionIds.some((id) => id.includes('synthetic'))).toBe(false);
  });
});
