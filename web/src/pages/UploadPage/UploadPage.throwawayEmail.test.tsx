import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import { UploadPage } from './UploadPage';
import {
  VISITOR_STATE_BY_POPULATION,
  coveredVisitorStates,
} from '../../test/visitorStates';

vi.mock('./components/UploadForm/UploadForm', () => ({
  default: () => <div data-testid="upload-form-stub" />,
}));

vi.mock('./components/ExploreCard/ExploreCard', () => ({
  ExploreCard: () => <div data-testid="explore-card-stub" />,
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/hooks/useAiGift', () => ({
  AI_GIFT_QUERY_KEY: ['aiGift'],
  useAiGift: () => null,
}));

let fakeData: unknown;
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: fakeData,
    isLoading: false,
    error: null,
    isError: false,
    refetch: () => {},
  }),
}));

const HINT =
  'On a throwaway email address, you can convert fewer cards at once. Change your email to convert more, or see the plans.';

function renderPage(userLocals: unknown) {
  fakeData = userLocals;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <HelmetProvider>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/upload']}>
          <Routes>
            <Route
              path="/upload"
              element={<UploadPage setErrorMessage={() => {}} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </HelmetProvider>
  );
}

describe('UploadPage throwaway email hint', () => {
  beforeEach(() => {
    globalThis.sessionStorage.clear();
    globalThis.localStorage.clear();
  });

  it('tells a free account on a throwaway address before it converts, with links out', () => {
    renderPage(VISITOR_STATE_BY_POPULATION['throwaway-email'].userLocals);

    expect(screen.getByText(/throwaway email address/).textContent).toBe(HINT);
    expect(
      screen.getByRole('link', { name: 'Change your email' })
    ).toHaveAttribute('href', '/account');
    expect(screen.getByRole('link', { name: 'see the plans' })).toHaveAttribute(
      'href',
      '/pricing/?source=upload-throwaway-hint'
    );
  });

  it.each(
    coveredVisitorStates({
      'throwaway-email':
        'unreachable: this population is the one that sees the hint',
    }).map((state) => [state.name, state.userLocals] as const)
  )('shows no throwaway hint to %s', (_name, userLocals) => {
    renderPage(userLocals);

    expect(screen.getByTestId('upload-form-stub')).toBeInTheDocument();
    expect(screen.queryByText(/throwaway/)).not.toBeInTheDocument();
  });

  it('shows no throwaway hint to a paying account even if the session marks its address as throwaway', () => {
    const pro = VISITOR_STATE_BY_POPULATION.pro.userLocals as {
      user: Record<string, unknown>;
    };
    renderPage({ ...pro, user: { ...pro.user, disposable_email: true } });

    expect(screen.getByTestId('upload-form-stub')).toBeInTheDocument();
    expect(screen.queryByText(/throwaway/)).not.toBeInTheDocument();
  });

  it('shows no throwaway hint while the session is still loading', () => {
    renderPage(undefined);

    expect(screen.getByTestId('upload-form-stub')).toBeInTheDocument();
    expect(screen.queryByText(/throwaway/)).not.toBeInTheDocument();
  });
});
