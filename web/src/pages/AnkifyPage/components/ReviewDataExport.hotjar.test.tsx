import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import ReviewDataExport from './ReviewDataExport';
import { Backend } from '../../../lib/backend/Backend';

const PAGE_ID = '0123456789abcdef0123456789abcdef';
const USER_TEXT = 'Qzx';

const makeBackend = (): Backend =>
  ({
    listAnkifySubscriptions: vi.fn(async () => []),
    listAnkifyNotionDatabases: vi.fn(async () => []),
    searchTopLevelPages: vi.fn(async () => [
      {
        id: 'parent-1',
        object: 'page',
        title: 'Qzx synthetic parent',
        url: `https://www.notion.so/Qzx-synthetic-parent-${PAGE_ID}`,
      },
    ]),
  }) as unknown as Backend;

const renderExport = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ReviewDataExport backend={makeBackend()} />
    </QueryClientProvider>
  );

const attributesHoldingUserText = () =>
  document.querySelectorAll(
    ['aria-label', 'title', 'alt', 'placeholder', 'href']
      .map((attribute) => `[${attribute}*="${USER_TEXT}"]`)
      .join(', ')
  );

describe('ReviewDataExport keeps the tracker out of Hotjar recordings', () => {
  afterEach(() => {
    globalThis.localStorage?.clear();
  });

  it('suppresses the saved tracker name and links it without its title', async () => {
    globalThis.localStorage?.setItem('ankify-export-database-id', PAGE_ID);
    globalThis.localStorage?.setItem(
      'ankify-export-database-title',
      'Qzx synthetic tracker'
    );
    globalThis.localStorage?.setItem(
      'ankify-export-database-url',
      `https://www.notion.so/Qzx-synthetic-tracker-${PAGE_ID}`
    );
    renderExport();

    const link = await screen.findByRole('link', {
      name: 'Qzx synthetic tracker',
    });
    expect(link).toHaveAttribute('href', `https://www.notion.so/${PAGE_ID}`);
    expect(link.closest('[data-hj-suppress]')).not.toBeNull();
    expect(attributesHoldingUserText()).toHaveLength(0);
  });

  it('suppresses the parent page title on the confirm step', async () => {
    renderExport();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Create my review tracker' })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: /Qzx synthetic parent/ })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Use this page' }));

    const heading = await screen.findByRole('heading', {
      name: /Qzx synthetic parent/,
    });
    expect(heading.closest('[data-hj-suppress]')).not.toBeNull();
    expect(attributesHoldingUserText()).toHaveLength(0);
  });
});
