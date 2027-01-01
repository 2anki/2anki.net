import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReactElement } from 'react';

import SearchObjectEntry from './index';

const mockNavigate = vi.fn();
const mockConvert = vi.fn();
const mockAddFavorite = vi.fn();
const mockDeleteFavorite = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    convert: mockConvert,
    addFavorite: mockAddFavorite,
    deleteFavorite: mockDeleteFavorite,
  }),
}));

const mockRedirectToLogin = vi.fn();
vi.mock('../../../../lib/backend/api', () => ({
  redirectToLogin: () => mockRedirectToLogin(),
}));

function renderEntry(
  overrides: Partial<Parameters<typeof SearchObjectEntry>[0]> = {}
) {
  const defaults = {
    isFavorite: false,
    title: 'Organic Chemistry',
    icon: undefined,
    url: 'https://notion.so/page-abc',
    id: 'page-abc',
    type: 'page',
    setFavorites: vi.fn(),
    setError: vi.fn(),
  };
  return render(
    <MemoryRouter initialEntries={['/notion']}>
      <SearchObjectEntry {...defaults} {...overrides} />
    </MemoryRouter>
  );
}

describe('Notion page favorites', () => {
  it('stars a database and lets the user remove it without leaving the results', async () => {
    mockAddFavorite.mockResolvedValueOnce(true);
    mockDeleteFavorite.mockResolvedValueOnce(true);
    renderEntry({ type: 'database' });

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Favorite this page',
        description: 'Organic Chemistry',
        pressed: false,
      })
    );
    const remove = await screen.findByRole('button', {
      name: 'Remove from favorites',
      pressed: true,
    });
    expect(mockAddFavorite).toHaveBeenCalledWith('page-abc', 'database');

    fireEvent.click(remove);
    expect(
      await screen.findByRole('button', {
        name: 'Favorite this page',
        pressed: false,
      })
    ).toBeInTheDocument();
    expect(mockDeleteFavorite).toHaveBeenCalledWith('page-abc');
  });

  it('keeps the star when the server cannot remove a favorite', async () => {
    mockDeleteFavorite.mockResolvedValueOnce(false);
    const setError = vi.fn();
    const setFavorites = vi.fn();
    renderEntry({ isFavorite: true, setError, setFavorites });
    const button = screen.getByRole('button', {
      name: 'Remove from favorites',
    });

    fireEvent.click(button);
    expect(button).toBeDisabled();
    await waitFor(() => expect(setError).toHaveBeenCalledOnce());
    expect(setFavorites).not.toHaveBeenCalled();
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('SearchObjectEntry rules link', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    mockConvert.mockClear();
  });

  it('keeps the page id in the rules link and the title out of it', () => {
    renderEntry({ title: 'Organic Chemistry', id: 'page-abc' });

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Configure rules',
        description: 'Organic Chemistry',
      })
    );

    expect(mockNavigate).toHaveBeenCalledOnce();
    const destination: string = mockNavigate.mock.calls[0][0];
    expect(destination).toBe('/rules/page-abc?type=page&returnTo=%2Fnotion');
    expect(destination).not.toMatch(/Organic/);
  });

  it('hands the title to the rules page through navigation state', () => {
    renderEntry({ title: 'Med & Law 101', id: 'page-xyz' });

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Configure rules',
        description: 'Med & Law 101',
      })
    );

    const [destination, options] = mockNavigate.mock.calls[0];
    expect(destination).not.toMatch(/Med|Law/);
    expect(options).toEqual({ state: { pageTitle: 'Med & Law 101' } });
  });
});

describe('SearchObjectEntry convert button', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    mockConvert.mockClear();
  });

  it('shows idle label "Convert" with accessible name "Convert to Anki" initially', () => {
    renderEntry();
    expect(
      screen.getByRole('button', { name: 'Convert to Anki' })
    ).toBeInTheDocument();
  });

  it('on 401: redirects to login instead of showing an error card', async () => {
    const setError = vi.fn();
    mockConvert.mockResolvedValue({ status: 401 });

    renderEntry({ setError });
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

    await waitFor(() => {
      expect(mockRedirectToLogin).toHaveBeenCalled();
    });
    expect(setError).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Convert to Anki' })
    ).toBeInTheDocument();
  });

  it('on 202: button becomes "In progress" (disabled) and shows downloads link', async () => {
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 5, restarted: false }),
    });

    renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'In progress' })
      ).toBeInTheDocument();
    });

    expect(screen.getByText(/Added to My decks/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'view' })).toHaveAttribute(
      'href',
      '/downloads'
    );
  });

  it('on 202 with restarted: true: shows "Re-making your deck" copy instead', async () => {
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 5, restarted: true }),
    });

    renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

    await waitFor(() => {
      expect(screen.getByText(/Re-making your deck/)).toBeInTheDocument();
    });

    expect(screen.queryByText(/Added to My decks/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'view' })).toHaveAttribute(
      'href',
      '/downloads'
    );
  });

  it('on a one-at-a-time 402: shows the one-at-a-time cue with Upgrade link to /pricing', async () => {
    mockConvert.mockResolvedValue({
      status: 402,
      json: async () => ({ reason: 'free_plan_one_at_a_time' }),
    });

    renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

    expect(
      await screen.findByText(
        'Free plan: 1 conversion at a time. Convert this page once your current deck is ready.'
      )
    ).toBeInTheDocument();

    expect(screen.getByRole('link', { name: 'Upgrade' })).toHaveAttribute(
      'href',
      '/pricing/'
    );
    expect(
      screen.queryByRole('link', { name: 'Auto Sync' })
    ).not.toBeInTheDocument();
  });

  describe('at the monthly limit', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('on a monthly limit 402: says how many cards were made and when the limit resets', async () => {
      mockConvert.mockResolvedValue({
        status: 402,
        json: async () => ({
          reason: 'monthly_limit',
          code: 'monthly_limit',
          cards_used: 100,
          limit: 100,
          reset_on: '2026-12-01T00:00:00.000Z',
        }),
      });

      renderEntry();
      fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

      const status = await screen.findByText(
        /You've used your 100 free cards this month\./
      );
      expect(status).toHaveTextContent(
        "You've used your 100 free cards this month. You've made 100 of 100. The limit resets on 1 December 2026. Upgrade"
      );
      expect(screen.getByRole('link', { name: 'Upgrade' })).toHaveAttribute(
        'href',
        '/pricing/'
      );
      expect(
        screen.queryByText(/one conversion at a time/)
      ).not.toBeInTheDocument();
    });

    it('on a monthly limit 402 without usage: keeps the paywall copy', async () => {
      mockConvert.mockResolvedValue({
        status: 402,
        json: async () => ({ reason: 'monthly_limit', code: 'monthly_limit' }),
      });

      renderEntry();
      fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

      expect(
        await screen.findByText(/Free plan: 1 conversion at a time\./)
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/undefined|NaN/);
    });

    it.each([
      ['a reset date years in the past', { reset_on: '2020-12-01' }],
      ['a reset date that does not exist', { reset_on: '2026-02-30' }],
      ['a count past the safe integers', { cards_used: 1e23 }],
      ['a limit over 100000', { limit: 999999999 }],
    ])(
      'on a monthly limit 402 with %s: keeps the paywall copy',
      async (_label, fields) => {
        mockConvert.mockResolvedValue({
          status: 402,
          json: async () => ({
            reason: 'monthly_limit',
            code: 'monthly_limit',
            cards_used: 100,
            limit: 100,
            reset_on: '2026-12-01T00:00:00.000Z',
            ...fields,
          }),
        });

        renderEntry();
        fireEvent.click(
          screen.getByRole('button', { name: 'Convert to Anki' })
        );

        expect(
          await screen.findByText(/Free plan: 1 conversion at a time\./)
        ).toBeInTheDocument();
        expect(document.body.textContent).not.toMatch(
          /undefined|NaN|Invalid Date|e\+/
        );
      }
    );
  });

  it('on 409: shows already-converting copy', async () => {
    mockConvert.mockResolvedValue({
      status: 409,
      json: async () => ({ reason: 'already_in_progress' }),
    });

    renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

    await waitFor(() => {
      expect(
        screen.getByText('Already converting this page.')
      ).toBeInTheDocument();
    });
  });

  it('lets the user retry a failed request from the same row', async () => {
    mockConvert
      .mockResolvedValueOnce({ status: 500 })
      .mockResolvedValueOnce({ status: 202, json: async () => ({ jobId: 6 }) });
    renderEntry();
    const convert = screen.getByRole('button', {
      name: 'Convert to Anki',
      description: 'Organic Chemistry',
    });
    fireEvent.click(convert);
    await screen.findByText("Couldn't queue this page. Try again.");
    fireEvent.click(convert);
    expect(await screen.findByRole('link', { name: 'view' })).toHaveAttribute(
      'href',
      '/downloads'
    );
    expect(mockConvert).toHaveBeenCalledTimes(2);
  });

  it('on other failure: shows generic error copy', async () => {
    mockConvert.mockResolvedValue({ status: 500, text: async () => '' });

    renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

    await waitFor(() => {
      expect(
        screen.getByText("Couldn't queue this page. Try again.")
      ).toBeInTheDocument();
    });
  });
});

describe('SearchObjectEntry keeps the page title out of Hotjar recordings', () => {
  const title = 'Qzx synthetic page';
  const pageId = '1'.repeat(32);

  it('labels the Notion, preview and rules actions without the title', () => {
    renderEntry({
      title,
      id: pageId,
      url: 'https://www.notion.com/Qzx-synthetic-page',
    });

    expect(
      document.querySelector(
        ['aria-label', 'title', 'href']
          .map((attribute) => `[${attribute}*="Qzx"]`)
          .join(', ')
      )
    ).toBeNull();
  });

  it('describes each action by the suppressed page title', () => {
    renderEntry({
      title,
      id: pageId,
      url: 'https://www.notion.com/Qzx-synthetic-page',
    });

    expect(
      screen.getByText(title).closest('[data-hj-suppress]')
    ).not.toBeNull();
    expect(
      screen.getByRole('link', { name: 'Open in Notion', description: title })
    ).toHaveAttribute('href', `https://www.notion.so/${pageId}`);
    expect(
      screen.getByRole('link', { name: 'Preview', description: title })
    ).toHaveAttribute('href', `/preview/${pageId}`);
    expect(
      screen.getByRole('button', {
        name: 'Configure rules',
        description: title,
      })
    ).toBeInTheDocument();
  });
});

function classesHiddenOnPhones(): Set<string> {
  const css = readFileSync(
    join(__dirname, 'SearchObjectEntry.module.css'),
    'utf8'
  );
  const hidden = new Set<string>();
  const phoneBlocks = css.matchAll(
    /@media \(max-width: 600px\)\s*\{([\s\S]*?\})\s*\}/g
  );
  for (const [, block] of phoneBlocks) {
    for (const [, selector, body] of block.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (/display:\s*none/.test(body)) {
        for (const [, name] of selector.matchAll(/\.([A-Za-z]+)/g)) {
          hidden.add(name);
        }
      }
    }
  }
  return hidden;
}

function localClassNames(element: Element | null): string[] {
  const names: string[] = [];
  for (let node = element; node != null; node = node.parentElement) {
    for (const scoped of Array.from(node.classList)) {
      const local =
        /^_([A-Za-z]+)_[A-Za-z0-9]+$/.exec(scoped)?.[1] ??
        /__([A-Za-z]+)___/.exec(scoped)?.[1] ??
        scoped;
      names.push(local);
    }
  }
  return names;
}

describe('SearchObjectEntry on a phone', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('keeps the one-at-a-time cue visible below 600px', () => {
    renderEntry({ conversionRunningElsewhere: true });

    const cue = screen.getByText(/Free plan: 1 conversion at a time\./);
    const hidden = classesHiddenOnPhones();

    expect(localClassNames(cue).filter((name) => hidden.has(name))).toEqual([]);
  });

  it('keeps the finished status visible below 600px', async () => {
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
    const props = {
      isFavorite: false,
      title: 'Organic Chemistry',
      icon: undefined,
      url: 'https://notion.so/page-abc',
      id: 'page-abc',
      type: 'page',
      setFavorites: vi.fn(),
      setError: vi.fn(),
    };
    const { rerender } = render(
      <MemoryRouter initialEntries={['/notion']}>
        <SearchObjectEntry {...props} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));
    await screen.findByText('In progress');

    rerender(
      <MemoryRouter initialEntries={['/notion']}>
        <SearchObjectEntry {...props} conversionOutcome="failed" />
      </MemoryRouter>
    );

    const status = await screen.findByText(/Failed/);
    const hidden = classesHiddenOnPhones();

    expect(localClassNames(status).filter((name) => hidden.has(name))).toEqual(
      []
    );
  });

  it('keeps the one-at-a-time cue with its Upgrade link on the refused page below 600px', async () => {
    mockConvert.mockResolvedValue({
      status: 402,
      json: async () => ({
        reason: 'free_plan_one_at_a_time',
        code: 'free_plan_one_at_a_time',
      }),
    });
    renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

    const cue = await screen.findByText(/Free plan: 1 conversion at a time\./);
    const hidden = classesHiddenOnPhones();

    expect(localClassNames(cue).filter((name) => hidden.has(name))).toEqual([]);
    expect(cue.parentElement).toContainElement(
      screen.getByRole('link', { name: 'Upgrade' })
    );
    expect(document.querySelector('[class*="convertStatus"]')).toBeNull();
  });

  describe.each([
    [
      'a queued page',
      { status: 202, json: async () => ({ jobId: 1, restarted: false }) },
      /Added to My decks/,
    ],
    [
      'a monthly limit 402 with usage',
      {
        status: 402,
        json: async () => ({
          reason: 'monthly_limit',
          code: 'monthly_limit',
          cards_used: 100,
          limit: 100,
          reset_on: '2026-12-01T00:00:00.000Z',
        }),
      },
      /You've used your 100 free cards this month\./,
    ],
    [
      'a monthly limit 402 without usage',
      {
        status: 402,
        json: async () => ({ reason: 'monthly_limit', code: 'monthly_limit' }),
      },
      /at a time\.\s+or wait\./,
    ],
    [
      'a one-at-a-time 402',
      {
        status: 402,
        json: async () => ({
          reason: 'free_plan_one_at_a_time',
          code: 'free_plan_one_at_a_time',
        }),
      },
      /Convert this page once your current deck is ready\./,
    ],
    [
      'a conflict',
      { status: 409, json: async () => ({ reason: 'already_in_progress' }) },
      /Already converting this page\./,
    ],
    [
      'a server error',
      { status: 500, json: async () => ({}) },
      /Couldn't queue this page\. Try again\./,
    ],
  ])('after %s', (_state, response, message) => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-20T09:00:00.000Z'));
      mockConvert.mockResolvedValue(response);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('shows the message below 600px', async () => {
      renderEntry();
      fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

      const shown = await screen.findByText(message);
      const hidden = classesHiddenOnPhones();

      expect(localClassNames(shown).filter((name) => hidden.has(name))).toEqual(
        []
      );
    });

    it('announces the message in a status region of the row', async () => {
      renderEntry();
      fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));

      const shown = await screen.findByText(message);

      expect(shown.closest('[role="status"]')).toContainElement(shown);
    });
  });

  it('announces the finished status in a status region of the row', async () => {
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
    const { rerender } = renderEntry();
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));
    await screen.findByText(/Added to My decks/);

    rerender(
      <MemoryRouter initialEntries={['/notion']}>
        <SearchObjectEntry
          isFavorite={false}
          title="Organic Chemistry"
          icon={undefined}
          url="https://notion.so/page-abc"
          id="page-abc"
          type="page"
          setFavorites={vi.fn()}
          setError={vi.fn()}
          conversionOutcome="done"
        />
      </MemoryRouter>
    );

    const status = await screen.findByText(/Done/);
    expect(status.closest('[role="status"]')).toHaveTextContent('Done · view');
  });

  it('lets the title wrap instead of cutting it off below 600px', () => {
    const css = readFileSync(
      join(__dirname, 'SearchObjectEntry.module.css'),
      'utf8'
    );
    const phoneBlocks = Array.from(
      css.matchAll(/@media \(max-width: 600px\)\s*\{([\s\S]*?\})\s*\}/g),
      ([, block]) => block
    ).join('\n');

    expect(phoneBlocks).toMatch(
      /\.objectMeta \.objectTitle\s*\{[^}]*white-space:\s*normal/
    );
  });
});

function remValueOf(css: string, className: string, property: string) {
  const rule = new RegExp(
    String.raw`(?:^|\n)\.${className}\s*\{([^}]*)\}`
  ).exec(css);
  const value =
    rule == null
      ? null
      : new RegExp(String.raw`${property}:\s*([\d.]+)rem`).exec(rule[1]);
  if (value == null) throw new Error(`no ${property} on .${className}`);
  return Number(value[1]);
}

describe('SearchObjectEntry spacing outside the phone layout', () => {
  const desktopCss = readFileSync(
    join(__dirname, 'SearchObjectEntry.module.css'),
    'utf8'
  ).replace(/@media \(max-width: 600px\)\s*\{[\s\S]*?\}\s*\}/g, '');

  it.each(['convertStatus', 'finishedStatus'])(
    'keeps the row gap plus the %s margin at 1rem',
    (status) => {
      expect(
        remValueOf(desktopCss, 'entry', 'gap') +
          remValueOf(desktopCss, status, 'margin-inline-end')
      ).toBe(1);
    }
  );

  it('paints the row background on hover or focus only where a pointer can hover outside the phone layout', () => {
    const css = readFileSync(
      join(__dirname, 'SearchObjectEntry.module.css'),
      'utf8'
    );
    const desktopHoverMedia =
      /@media \(hover: hover\) and \(min-width: 601px\)\s*\{[\s\S]*?\}\s*\}/g;
    const outsideDesktopHoverMedia = css.replace(desktopHoverMedia, '');

    expect(css).toMatch(
      /@media \(hover: hover\) and \(min-width: 601px\)\s*\{\s*\.entry:hover,\s*\.entry:focus-within\s*\{\s*background:[^;]+;\s*\}/
    );
    expect(outsideDesktopHoverMedia).not.toMatch(
      /\.entry:(?:hover|focus-within)[^{]*\{[^}]*background:/
    );
  });
});

describe('SearchObjectEntry after the job status checks stopped', () => {
  const props = {
    isFavorite: false,
    title: 'Organic Chemistry',
    icon: undefined,
    url: 'https://notion.so/page-abc',
    id: 'page-abc',
    type: 'page',
    setFavorites: vi.fn(),
    setError: vi.fn(),
  };

  async function queuedThenStopped(onCheckAgain = vi.fn()) {
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
    const { rerender } = render(
      <MemoryRouter initialEntries={['/notion']}>
        <SearchObjectEntry {...props} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Anki' }));
    await screen.findByText(/Added to My decks/);
    rerenderEntry = rerender;
    rerender(
      <MemoryRouter initialEntries={['/notion']}>
        <SearchObjectEntry
          {...props}
          pollingStopped
          onCheckAgain={onCheckAgain}
        />
      </MemoryRouter>
    );
  }

  let rerenderEntry: (ui: ReactElement) => void = () => {};

  function renderAgainChecking() {
    rerenderEntry(
      <MemoryRouter initialEntries={['/notion']}>
        <SearchObjectEntry {...props} rechecking />
      </MemoryRouter>
    );
  }

  it('says the deck is still building, keeps In progress and never says Done', async () => {
    await queuedThenStopped();

    const region = screen
      .getByText(/Still building this deck\./)
      .closest('[role="status"]');
    expect(region).not.toBeNull();
    expect(screen.getByRole('button', { name: 'In progress' })).toBeDisabled();
    expect(screen.queryByText(/Done/)).not.toBeInTheDocument();
  });

  it('offers a check again button that asks the list to check again', async () => {
    const onCheckAgain = vi.fn();
    await queuedThenStopped(onCheckAgain);

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));

    expect(onCheckAgain).toHaveBeenCalledOnce();
  });

  it('names the page in the check again button description', async () => {
    await queuedThenStopped();

    expect(
      screen.getByRole('button', {
        name: 'Check again',
        description: 'Organic Chemistry',
      })
    ).toBeInTheDocument();
  });

  it('says Checking instead of Added while the list checks again', async () => {
    await queuedThenStopped();
    renderAgainChecking();

    expect(screen.getByRole('status')).toHaveTextContent(
      'Checking if your deck is ready.'
    );
    expect(screen.queryByText(/Added to My decks/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Done/)).not.toBeInTheDocument();
  });

  it('lets the checking sentence wrap instead of cutting it off', async () => {
    await queuedThenStopped();
    renderAgainChecking();

    expect(
      screen.getByText('Checking if your deck is ready.').className
    ).toMatch(/convertStatusWrap/);
  });

  it('keeps the still-building message visible below 600px', async () => {
    await queuedThenStopped();

    const shown = screen.getByText(/Still building this deck\./);
    const hidden = classesHiddenOnPhones();

    expect(localClassNames(shown).filter((name) => hidden.has(name))).toEqual(
      []
    );
  });
});
