import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import NotionDatabasePicker from './NotionDatabasePicker';
import { Backend } from '../../../lib/backend/Backend';

describe('NotionDatabasePicker Hotjar suppression', () => {
  test('suppresses Notion database titles from Hotjar recordings', async () => {
    const backend = {
      listAnkifyNotionDatabases: vi.fn(async () => [
        {
          id: 'db-1',
          title: 'synthetic-database',
          url: null,
          has_review_shape: false,
        },
      ]),
    } as unknown as Backend;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <NotionDatabasePicker
          backend={backend}
          value=""
          onChange={vi.fn()}
          onWantToCreate={vi.fn()}
        />
      </QueryClientProvider>
    );

    const option = await screen.findByRole('option', {
      name: 'synthetic-database',
    });
    expect(option.closest('[data-hj-suppress]')).not.toBeNull();
  });
});
