import { act, fireEvent, render, screen } from '@testing-library/react';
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

const pages: NotionObject[] = [
  {
    object: 'page',
    id: 'page-first',
    title: 'Cell Biology',
    url: 'https://notion.so/page-first',
    isFavorite: false,
  },
];

function setVisibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

async function advance(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

function convertButton(): HTMLElement {
  const row = screen.getByText('Cell Biology').closest('[data-hj-suppress]');
  if (!(row instanceof HTMLElement)) throw new Error('no row');
  return row.querySelector('button') as HTMLElement;
}

describe.each([
  ['a free user', true],
  ['a paying user', false],
])('ListSearchResults when %s returns to the tab', (_who, freePlan) => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockConvert.mockReset();
    mockGetJobs.mockReset();
    mockConvert.mockResolvedValue({
      status: 202,
      json: async () => ({ jobId: 1, restarted: false }),
    });
    mockGetJobs.mockResolvedValue([
      { id: 1, object_id: 'page-first', status: 'done' },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
  });

  it('checks once straight away and shows the finished deck', async () => {
    render(
      <MemoryRouter>
        <ListSearchResults
          results={pages}
          setFavorites={vi.fn()}
          setError={vi.fn()}
          freePlan={freePlan}
        />
      </MemoryRouter>
    );
    fireEvent.click(convertButton());
    await advance(0);
    setVisibility('hidden');
    await advance(FAST_POLL_MS * 3);
    expect(mockGetJobs).not.toHaveBeenCalled();

    setVisibility('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await advance(0);

    expect(mockGetJobs).toHaveBeenCalledTimes(1);
    expect(convertButton()).toHaveTextContent('Convert');
    expect(
      screen.getByText('Cell Biology').closest('[data-hj-suppress]')
    ).toHaveTextContent('Done');
  });
});
