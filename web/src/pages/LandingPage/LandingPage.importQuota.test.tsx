import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import LandingPage from './LandingPage';
import notionCopy from './copy/notion';
import pdfCopy from './copy/pdf';
import ankiToNotionCopy from './copy/ankiToNotion';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({ data: undefined, isLoading: false }),
}));

function renderLandingPage(children: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>{children}</HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('LandingPage import quota line', () => {
  it('shows the notes cap on the deck-to-Notion page', () => {
    renderLandingPage(
      <LandingPage copy={ankiToNotionCopy} setErrorMessage={vi.fn()} />
    );
    expect(screen.getAllByText(/notes per import/).length).toBeGreaterThan(0);
  });

  it.each([
    ['notion', notionCopy],
    ['pdf', pdfCopy],
  ])('leaves the import cap off the %s upload page', (_name, copy) => {
    renderLandingPage(<LandingPage copy={copy} setErrorMessage={vi.fn()} />);
    expect(screen.queryAllByText(/per import/)).toHaveLength(0);
  });
});
