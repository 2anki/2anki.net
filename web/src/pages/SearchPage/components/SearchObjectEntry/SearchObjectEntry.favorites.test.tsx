import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import SearchObjectEntry from './index';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ convert: vi.fn() }),
}));

vi.mock('../../../../lib/backend/api', () => ({
  redirectToLogin: vi.fn(),
}));

describe('SearchObjectEntry rules link from favorites', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
  });

  it('keeps the page id and returnTo=/favorites in the rules link and the title out of it', () => {
    render(
      <MemoryRouter initialEntries={['/favorites']}>
        <SearchObjectEntry
          isFavorite
          title="Organic Chemistry"
          icon={undefined}
          url="https://notion.so/page-abc"
          id="page-abc"
          type="page"
          setFavorites={vi.fn()}
          setError={vi.fn()}
        />
      </MemoryRouter>
    );

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Configure rules',
        description: 'Organic Chemistry',
      })
    );

    expect(mockNavigate).toHaveBeenCalledOnce();
    const [destination, options] = mockNavigate.mock.calls[0];
    expect(destination).toBe('/rules/page-abc?type=page&returnTo=%2Ffavorites');
    expect(options).toEqual({ state: { pageTitle: 'Organic Chemistry' } });
  });
});
