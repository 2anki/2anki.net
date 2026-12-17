import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, test, vi } from 'vitest';

import HeardAboutTab from './HeardAboutTab';

const respondWith = (status: number, body: unknown) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: status < 400,
      status,
      statusText: 'status',
      json: async () => body,
    })
  );
};

const renderTab = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <HeardAboutTab />
    </QueryClientProvider>
  );

const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

describe('HeardAboutTab', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('shows one row per month and country with a count for each answer', async () => {
    respondWith(200, {
      counts: [
        { month: '2026-12', country: 'NO', source: 'search', count: 3 },
        { month: '2026-12', country: 'NO', source: null, count: 2 },
        { month: '2026-12', country: null, source: 'ai_assistant', count: 1 },
      ],
      notes: [],
      as_of: '2026-12-17T10:00:00.000Z',
    });
    renderTab();

    const [, norway, unknown] = await screen.findAllByRole('row');
    expect(cellsOf(norway)).toEqual([
      '2026-12',
      'NO',
      '0',
      '0',
      '0',
      '3',
      '0',
      '0',
      '2',
    ]);
    expect(cellsOf(unknown)).toEqual([
      '2026-12',
      'Unknown',
      '0',
      '0',
      '0',
      '0',
      '1',
      '0',
      '0',
    ]);
  });

  test('keeps written notes out of session recordings', async () => {
    respondWith(200, {
      counts: [],
      notes: [
        {
          month: '2026-12',
          country: 'NO',
          source: 'other',
          detail: 'a poster',
        },
      ],
      as_of: '2026-12-17T10:00:00.000Z',
    });
    renderTab();

    const note = await screen.findByText('a poster');
    expect(note).toHaveAttribute('data-hj-suppress');
  });

  test('says when nobody has answered', async () => {
    respondWith(200, {
      counts: [],
      notes: [],
      as_of: '2026-12-17T10:00:00.000Z',
    });
    renderTab();

    expect(await screen.findByText('No answers yet.')).toBeInTheDocument();
  });

  test('shows the server message when the read fails', async () => {
    respondWith(500, { message: 'Failed to load answers' });
    renderTab();

    expect(
      await screen.findByText('Failed to load answers')
    ).toBeInTheDocument();
  });
});
