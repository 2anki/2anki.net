import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import ListSearchResults from './ListSearchResults';
import i18n from '../../../lib/i18n';
import deCommon from '../../../lib/i18n/locales/de/common.json';
import deSearch from '../../../lib/i18n/locales/de/search.json';
import NotionObject from '../../../lib/interfaces/NotionObject';

const mockConvert = vi.fn();
const mockGetJobs = vi.fn();
vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ convert: mockConvert, getJobs: mockGetJobs }),
}));

const CUE =
  'Free plan: 1 conversion at a time. Convert this page once your current deck is ready.';
const FAST_POLL_MS = 5000;
const SLOW_POLL_MS = 30000;
const FAST_CHECKS = 24;
const MAX_CHECKS = 40;

const pages: NotionObject[] = [
  {
    object: 'page',
    id: 'page-first',
    title: 'Cell Biology',
    url: 'https://notion.so/page-first',
    isFavorite: false,
  },
  {
    object: 'page',
    id: 'page-second',
    title: 'Organic Chemistry',
    url: 'https://notion.so/page-second',
    isFavorite: false,
  },
];

const acceptedAs = (jobId: number) => ({
  status: 202,
  json: async () => ({ jobId, restarted: false }),
});

function renderList(freePlan: boolean | undefined) {
  return render(
    <MemoryRouter>
      <ListSearchResults
        results={pages}
        setFavorites={vi.fn()}
        setError={vi.fn()}
        freePlan={freePlan}
      />
    </MemoryRouter>
  );
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

function rowOf(title: string): HTMLElement {
  const row = screen.getByText(title).closest('[data-hj-suppress]');
  if (!(row instanceof HTMLElement)) throw new Error(`no row for ${title}`);
  return row;
}

const CONVERT_BUTTON = ['Convert to Anki', 'In progress']
  .map((label) => `button[aria-label="${label}"]`)
  .join(', ');

function convertButtonIn(title: string): HTMLElement {
  return rowOf(title).querySelector(CONVERT_BUTTON) as HTMLElement;
}

async function convert(title: string) {
  fireEvent.click(convertButtonIn(title));
  await advance(0);
}

const PLANS: [string, boolean | undefined][] = [
  ['a free user', true],
  ['a paying user', false],
  ['a list that does not know the plan', undefined],
];

describe('ListSearchResults moves the converted page to its finished state', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockConvert.mockReset();
    mockGetJobs.mockReset();
    mockConvert.mockResolvedValue(acceptedAs(1));
    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'started' },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  describe.each(PLANS)('for %s', (_who, freePlan) => {
    it.each([
      ['done', 'Done'],
      ['failed', 'Failed'],
      ['cancelled', 'Cancelled'],
      ['interrupted', 'Interrupted'],
    ])(
      'shows %s without a reload and lets the page convert again',
      async (terminal, label) => {
        renderList(freePlan);
        await convert('Cell Biology');
        expect(convertButtonIn('Cell Biology')).toHaveTextContent(
          'In progress'
        );

        await advance(FAST_POLL_MS);
        expect(convertButtonIn('Cell Biology')).toHaveTextContent(
          'In progress'
        );

        mockGetJobs.mockResolvedValue([
          { id: 1, object_id: 'page-first', status: terminal },
        ]);
        await advance(FAST_POLL_MS);

        const row = rowOf('Cell Biology');
        expect(convertButtonIn('Cell Biology')).toHaveTextContent('Convert');
        expect(convertButtonIn('Cell Biology')).toBeEnabled();
        expect(row).toHaveTextContent(label);
        expect(row.querySelector('a[href="/downloads"]')).toHaveTextContent(
          'view'
        );
        expect(row).not.toHaveTextContent('Added to My decks');
      }
    );

    it('stops asking for job status once the converted deck is finished', async () => {
      mockGetJobs.mockResolvedValue([
        { id: 1, object_id: 'page-first', status: 'done' },
      ]);
      renderList(freePlan);
      await convert('Cell Biology');

      await advance(FAST_POLL_MS * 4);

      expect(mockGetJobs).toHaveBeenCalledTimes(1);
    });

    it('returns the page to Convert when its job is gone from My decks', async () => {
      renderList(freePlan);
      await convert('Cell Biology');

      mockGetJobs.mockResolvedValue([]);
      await advance(FAST_POLL_MS);

      const row = rowOf('Cell Biology');
      expect(convertButtonIn('Cell Biology')).toHaveTextContent('Convert');
      expect(row.querySelector('a[href="/downloads"]')).toBeNull();
    });

    it('slows down after two minutes and stops after the last check, keeping In progress', async () => {
      renderList(freePlan);
      await convert('Cell Biology');

      await advance(FAST_POLL_MS * FAST_CHECKS);
      expect(mockGetJobs).toHaveBeenCalledTimes(FAST_CHECKS);

      await advance(FAST_POLL_MS * 5);
      expect(mockGetJobs).toHaveBeenCalledTimes(FAST_CHECKS);

      await advance(SLOW_POLL_MS - FAST_POLL_MS * 5);
      expect(mockGetJobs).toHaveBeenCalledTimes(FAST_CHECKS + 1);

      await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));
      expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS);

      await advance(SLOW_POLL_MS * 10);
      expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS);
      expect(convertButtonIn('Cell Biology')).toHaveTextContent('In progress');
    });

    it('says the deck is still building once the checks stop, without a Done', async () => {
      renderList(freePlan);
      await convert('Cell Biology');
      expect(rowOf('Cell Biology')).not.toHaveTextContent('Still building');

      await advance(FAST_POLL_MS * FAST_CHECKS);
      await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));

      const row = rowOf('Cell Biology');
      expect(row).toHaveTextContent('Still building this deck.');
      expect(row).not.toHaveTextContent('Done');
      expect(convertButtonIn('Cell Biology')).toHaveTextContent('In progress');
      expect(
        within(row).getByRole('button', { name: 'Check again' })
      ).toBeEnabled();
    });

    it('checks again on request and shows Done when the deck is ready', async () => {
      renderList(freePlan);
      await convert('Cell Biology');
      await advance(FAST_POLL_MS * FAST_CHECKS);
      await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));
      mockGetJobs.mockResolvedValue([
        { id: 1, object_id: 'page-first', status: 'done' },
      ]);

      fireEvent.click(
        within(rowOf('Cell Biology')).getByRole('button', {
          name: 'Check again',
        })
      );
      await advance(FAST_POLL_MS);

      const row = rowOf('Cell Biology');
      expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS + 1);
      expect(row).toHaveTextContent('Done');
      expect(row).not.toHaveTextContent('Still building');
      expect(convertButtonIn('Cell Biology')).toHaveTextContent('Convert');
    });

    it('starts another full round of checks after Check again', async () => {
      renderList(freePlan);
      await convert('Cell Biology');
      await advance(FAST_POLL_MS * FAST_CHECKS);
      await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));

      fireEvent.click(
        within(rowOf('Cell Biology')).getByRole('button', {
          name: 'Check again',
        })
      );
      await advance(0);
      expect(rowOf('Cell Biology')).not.toHaveTextContent('Still building');

      await advance(FAST_POLL_MS * FAST_CHECKS);
      await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));
      await advance(SLOW_POLL_MS * 10);

      expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS * 2);
      expect(rowOf('Cell Biology')).toHaveTextContent('Still building');
    });

    it('keeps keyboard focus in the row after Check again', async () => {
      renderList(freePlan);
      await convert('Cell Biology');
      await advance(FAST_POLL_MS * FAST_CHECKS);
      await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));
      const checkAgainButton = within(rowOf('Cell Biology')).getByRole(
        'button',
        { name: 'Check again' }
      );
      checkAgainButton.focus();

      fireEvent.click(checkAgainButton);
      await advance(0);

      expect(checkAgainButton).not.toBeInTheDocument();
      expect(document.activeElement).toBe(screen.getByText('Cell Biology'));
      expect(rowOf('Cell Biology')).toContainElement(
        document.activeElement as HTMLElement
      );
    });

    it('checks right away after Check again and says Checking while the deck builds', async () => {
      renderList(freePlan);
      await convert('Cell Biology');
      await advance(FAST_POLL_MS * FAST_CHECKS);
      await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));

      fireEvent.click(
        within(rowOf('Cell Biology')).getByRole('button', {
          name: 'Check again',
        })
      );
      await advance(0);

      const row = rowOf('Cell Biology');
      expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS + 1);
      expect(row.querySelector('[role="status"]')).toHaveTextContent(
        'Checking if your deck is ready.'
      );
      expect(row).not.toHaveTextContent('Added to My decks');
      expect(row).not.toHaveTextContent('Done');
      expect(convertButtonIn('Cell Biology')).toHaveTextContent('In progress');

      await advance(FAST_POLL_MS);
      expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS + 2);
      expect(row.querySelector('[role="status"]')).toHaveTextContent(
        'Checking if your deck is ready.'
      );
    });

    it('keeps the status region and its text the same while the job keeps running', async () => {
      renderList(freePlan);
      await convert('Cell Biology');
      const region = rowOf('Cell Biology').querySelector('[role="status"]');
      const textBefore = region?.textContent;

      for (let poll = 0; poll < 3; poll += 1) {
        await advance(FAST_POLL_MS);
        expect(rowOf('Cell Biology').querySelector('[role="status"]')).toBe(
          region
        );
        expect(region?.textContent).toBe(textBefore);
      }
      expect(mockGetJobs).toHaveBeenCalledTimes(3);
      expect(textBefore).toMatch(/Added to My decks/);
    });

    it('marks only the page that was still converting as still building', async () => {
      mockConvert
        .mockResolvedValueOnce(acceptedAs(1))
        .mockResolvedValueOnce(acceptedAs(2));
      renderList(false);
      await convert('Cell Biology');
      await convert('Organic Chemistry');
      mockGetJobs.mockResolvedValue([
        { id: 1, object_id: 'page-first', status: 'started' },
        { id: 2, object_id: 'page-second', status: 'done' },
      ]);

      await advance(FAST_POLL_MS * FAST_CHECKS);
      await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));

      expect(rowOf('Cell Biology')).toHaveTextContent('Still building');
      expect(rowOf('Organic Chemistry')).not.toHaveTextContent(
        'Still building'
      );
      expect(rowOf('Organic Chemistry')).toHaveTextContent('Done');
    });

    it('does not spend checks while the tab is hidden', async () => {
      renderList(freePlan);
      await convert('Cell Biology');
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      });

      await advance(FAST_POLL_MS * MAX_CHECKS * 2);

      expect(mockGetJobs).not.toHaveBeenCalled();
    });
  });

  it('moves only the page whose job finished when two pages convert', async () => {
    mockConvert
      .mockResolvedValueOnce(acceptedAs(1))
      .mockResolvedValueOnce(acceptedAs(2));
    renderList(false);
    await convert('Cell Biology');
    await convert('Organic Chemistry');

    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'started' },
      { id: 2, object_id: 'page-second', status: 'done' },
    ]);
    await advance(FAST_POLL_MS);

    expect(convertButtonIn('Cell Biology')).toHaveTextContent('In progress');
    expect(convertButtonIn('Organic Chemistry')).toHaveTextContent('Convert');

    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'failed' },
      { id: 2, object_id: 'page-second', status: 'done' },
    ]);
    await advance(FAST_POLL_MS);

    expect(rowOf('Cell Biology')).toHaveTextContent('Failed');
    expect(rowOf('Organic Chemistry')).toHaveTextContent('Done');
    await advance(FAST_POLL_MS * 4);
    expect(mockGetJobs).toHaveBeenCalledTimes(2);
  });

  it('says Added on a page converted while two stopped pages check again', async () => {
    const threePages: NotionObject[] = [
      ...pages,
      {
        object: 'page',
        id: 'page-third',
        title: 'Human Anatomy',
        url: 'https://notion.so/page-third',
        isFavorite: false,
      },
    ];
    mockConvert
      .mockResolvedValueOnce(acceptedAs(1))
      .mockResolvedValueOnce(acceptedAs(2))
      .mockResolvedValueOnce(acceptedAs(3));
    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'started' },
      { id: 2, object_id: 'page-second', status: 'started' },
    ]);
    render(
      <MemoryRouter>
        <ListSearchResults
          results={threePages}
          setFavorites={vi.fn()}
          setError={vi.fn()}
          freePlan={false}
        />
      </MemoryRouter>
    );
    await convert('Cell Biology');
    await convert('Organic Chemistry');
    await advance(FAST_POLL_MS * FAST_CHECKS);
    await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS));
    expect(rowOf('Cell Biology')).toHaveTextContent('Still building');
    expect(rowOf('Organic Chemistry')).toHaveTextContent('Still building');

    fireEvent.click(
      within(rowOf('Cell Biology')).getByRole('button', {
        name: 'Check again',
      })
    );
    await advance(0);
    await convert('Human Anatomy');

    const statusOf = (title: string) =>
      rowOf(title).querySelector('[role="status"]');
    expect(statusOf('Human Anatomy')).toHaveTextContent('Added to My decks');
    expect(statusOf('Human Anatomy')).not.toHaveTextContent(
      'Checking if your deck is ready.'
    );
    expect(statusOf('Cell Biology')).toHaveTextContent(
      'Checking if your deck is ready.'
    );
  });

  it('starts a fresh round of checks when a finished page converts again', async () => {
    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'done' },
    ]);
    renderList(false);
    await convert('Cell Biology');
    await advance(FAST_POLL_MS);
    expect(rowOf('Cell Biology')).toHaveTextContent('Done');

    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: true }),
    });
    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'started' },
    ]);
    await convert('Cell Biology');

    expect(convertButtonIn('Cell Biology')).toHaveTextContent('In progress');
    expect(rowOf('Cell Biology')).toHaveTextContent('Re-making your deck');
    expect(rowOf('Cell Biology')).not.toHaveTextContent('Done');

    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'done' },
    ]);
    await advance(FAST_POLL_MS);

    expect(rowOf('Cell Biology')).toHaveTextContent('Done');
    expect(mockGetJobs).toHaveBeenCalledTimes(2);
  });

  it('shows the free plan cue on a finished page while another page converts', async () => {
    mockConvert
      .mockResolvedValueOnce(acceptedAs(1))
      .mockResolvedValueOnce(acceptedAs(2));
    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'done' },
    ]);
    renderList(true);
    await convert('Cell Biology');
    await advance(FAST_POLL_MS);
    expect(screen.queryByText(CUE)).not.toBeInTheDocument();

    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'done' },
      { id: 2, object_id: 'page-second', status: 'started' },
    ]);
    await convert('Organic Chemistry');

    expect(rowOf('Cell Biology')).toHaveTextContent(CUE);
    expect(convertButtonIn('Cell Biology')).toBeEnabled();
  });

  it.each([
    [
      'a monthly limit refusal',
      {
        status: 402,
        json: async () => ({ reason: 'monthly_limit', code: 'monthly_limit' }),
      },
    ],
    ['an already-converting refusal', { status: 409, json: async () => ({}) }],
    ['a server error', { status: 500, json: async () => ({}) }],
  ])(
    'never asks a paying user for job status after %s',
    async (_what, response) => {
      mockConvert.mockResolvedValue(response);
      renderList(false);
      await convert('Cell Biology');

      await advance(FAST_POLL_MS * 3);

      expect(mockGetJobs).not.toHaveBeenCalled();
    }
  );

  it('never asks a paying user for job status before anything converts', async () => {
    renderList(false);

    await advance(FAST_POLL_MS * 3);

    expect(mockGetJobs).not.toHaveBeenCalled();
  });

  it('clears the cue after a one-at-a-time refusal on a list that does not know the plan', async () => {
    mockConvert.mockResolvedValue({
      status: 402,
      json: async () => ({
        reason: 'free_plan_one_at_a_time',
        code: 'free_plan_one_at_a_time',
      }),
    });
    renderList(undefined);
    await convert('Organic Chemistry');
    expect(rowOf('Organic Chemistry')).toHaveTextContent(CUE);

    mockGetJobs.mockResolvedValue([
      { id: 9, object_id: 'page-elsewhere', status: 'done' },
    ]);
    await advance(FAST_POLL_MS);

    expect(screen.queryByText(CUE)).not.toBeInTheDocument();
    expect(convertButtonIn('Organic Chemistry')).toBeEnabled();
  });

  it("shows the finished state in the reader's language", async () => {
    await i18n.changeLanguage('de');
    try {
      mockGetJobs.mockResolvedValue([
        { id: 1, object_id: 'page-first', status: 'done' },
      ]);
      renderList(false);
      fireEvent.click(
        screen.getAllByRole('button', { name: deSearch.entry.convertToAnki })[0]
      );
      await advance(0);
      await advance(FAST_POLL_MS);

      const row = rowOf('Cell Biology');
      expect(row).toHaveTextContent(deCommon.status.done);
      expect(row.querySelector('a[href="/downloads"]')).toHaveTextContent(
        deSearch.entry.view
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
