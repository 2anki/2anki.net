import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import RulesPage from './RulesPage';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => mockApi,
}));

vi.mock('../../components/CardOptionsForm/CardOptionsForm', () => ({
  CardOptionsForm: vi.fn((_props: unknown, _ref: unknown) => (
    <div data-testid="card-options-form" />
  )),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({ data: undefined }),
}));

const mockApi = {
  getRules: vi.fn(),
  getFavorites: vi.fn(),
  deleteRules: vi.fn(),
  deleteSettings: vi.fn(),
  addFavorite: vi.fn(),
  deleteFavorite: vi.fn(),
  saveRules: vi.fn(),
};

function LandingProbe() {
  const location = useLocation();
  return (
    <div data-testid="landing">{`${location.pathname}${location.search}`}</div>
  );
}

describe('RulesPage back target without returnTo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi.getRules.mockResolvedValue(null);
    mockApi.getFavorites.mockResolvedValue([]);
  });

  it('goes back to /notion when the URL carries no returnTo', async () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={['/rules/page-abc']}>
          <Routes>
            <Route
              path="/rules/:id"
              element={<RulesPage setErrorMessage={vi.fn()} />}
            />
            <Route path="*" element={<LandingProbe />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    );
    fireEvent.click(await screen.findByRole('button', { name: /back/i }));
    expect(await screen.findByTestId('landing')).toHaveTextContent(
      /^\/notion$/
    );
  });
});
