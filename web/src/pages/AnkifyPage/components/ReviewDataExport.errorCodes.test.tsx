import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n from '../../../lib/i18n';
import ReviewDataExport from './ReviewDataExport';
import { Backend } from '../../../lib/backend/Backend';

type ExportResult = Awaited<ReturnType<Backend['exportAnkifyReviewData']>>;

const renderExport = (result: ExportResult) => {
  const backend = {
    listAnkifySubscriptions: vi.fn(async () => []),
    listAnkifyNotionDatabases: vi.fn(async () => []),
    exportAnkifyReviewData: vi.fn(async () => result),
  } as unknown as Backend;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ReviewDataExport backend={backend} />
    </QueryClientProvider>
  );
};

const runExport = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Update Notion' }));
};

describe('ReviewDataExport answering error codes', () => {
  beforeEach(async () => {
    globalThis.localStorage?.clear();
    globalThis.localStorage?.setItem('ankify-export-database-id', 'tracker-db');
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    globalThis.localStorage?.clear();
  });

  it('shows each reason once in words, never the code', async () => {
    renderExport({
      exported: 1,
      skipped: 0,
      errors: ['day_failed', 'day_failed', 'tracker_property_invalid'],
      totalDays: 4,
    });

    await runExport();

    expect(
      await screen.findByText(
        "Notion didn't save some days. Run the export again to retry them."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Notion refused a column value. Date must be a date column and Reviews a number column.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.queryByText(/day_failed|tracker_property_invalid/)).toBe(
      null
    );
  });

  it('offers a fresh tracker when every day failed on a column', async () => {
    renderExport({
      exported: 0,
      skipped: 0,
      errors: ['tracker_property_invalid', 'tracker_property_invalid'],
      totalDays: 2,
    });

    await runExport();

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Make a fresh tracker' })
      ).toBeInTheDocument()
    );
  });

  it('does not offer a fresh tracker when every day failed for another reason', async () => {
    renderExport({
      exported: 0,
      skipped: 0,
      errors: ['day_failed'],
      totalDays: 1,
    });

    await runExport();

    await screen.findByText('None of your 1 days could be updated.', {
      exact: false,
    });
    expect(screen.queryByRole('button', { name: 'Make a fresh tracker' })).toBe(
      null
    );
  });
});
