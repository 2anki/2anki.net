import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import ListSearchResults from './ListSearchResults';
import NotionObject from '../../../lib/interfaces/NotionObject';

const mockConvert = vi.fn();
const mockGetJobs = vi.fn();
vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ convert: mockConvert, getJobs: mockGetJobs }),
}));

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

const STILL_RUNNING = [{ id: 1, object_id: 'page-first', status: 'started' }];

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

async function convert(title: string) {
  const button = rowOf(title).querySelector(
    'button[aria-label="Convert to Anki"], button[aria-label="In progress"]'
  ) as HTMLElement;
  fireEvent.click(button);
  await advance(0);
}

async function runUntilTheLastCheck() {
  await advance(FAST_POLL_MS * FAST_CHECKS);
  await advance(SLOW_POLL_MS * (MAX_CHECKS - FAST_CHECKS - 1));
}

describe('ListSearchResults after the job status checks stop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockConvert.mockReset();
    mockGetJobs.mockReset();
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
    mockGetJobs.mockResolvedValue(STILL_RUNNING);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('says still building when the last check fails', async () => {
    renderList(true);
    await convert('Cell Biology');
    await runUntilTheLastCheck();
    expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS - 1);

    mockGetJobs.mockRejectedValue(new Error('offline'));
    await advance(SLOW_POLL_MS);

    const row = rowOf('Cell Biology');
    expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS);
    expect(row).toHaveTextContent('Still building this deck.');
    expect(row).not.toHaveTextContent('Done');
    expect(
      within(row).getByRole('button', { name: 'Check again' })
    ).toBeEnabled();
  });

  it('checks the stopped page again after a one-at-a-time refusal on another page', async () => {
    renderList(true);
    await convert('Cell Biology');
    await runUntilTheLastCheck();
    await advance(SLOW_POLL_MS);
    expect(rowOf('Cell Biology')).toHaveTextContent(
      'Still building this deck.'
    );

    mockConvert.mockResolvedValue({
      status: 402,
      json: async () => ({
        reason: 'free_plan_one_at_a_time',
        code: 'free_plan_one_at_a_time',
      }),
    });
    await convert('Organic Chemistry');
    await advance(FAST_POLL_MS);

    const row = rowOf('Cell Biology');
    expect(mockGetJobs).toHaveBeenCalledTimes(MAX_CHECKS + 1);
    expect(row).toHaveTextContent('Added to My decks');
    expect(row).not.toHaveTextContent('Still building this deck.');
  });
});
