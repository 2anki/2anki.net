import '@testing-library/jest-dom';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import type NotionObject from '../../../lib/interfaces/NotionObject';
import SearchContainer from './SearchContainer';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('keeps a saved star when an earlier Notion refresh finishes', async () => {
  vi.useFakeTimers();
  const backend = get2ankiApi();
  const page = {
    id: 'biology',
    title: 'Biology',
    object: 'page',
    url: '',
    isFavorite: false,
  };
  const refresh = Promise.withResolvers<NotionObject[]>();
  vi.spyOn(backend, 'getFavorites').mockResolvedValue([]);
  vi.spyOn(backend, 'searchTopLevelPages')
    .mockResolvedValueOnce([page])
    .mockReturnValue(refresh.promise);
  const save = vi.spyOn(backend, 'addFavorite').mockResolvedValue(true);
  await act(async () => {
    render(
      <MemoryRouter initialEntries={['/notion']}>
        <SearchContainer
          backend={backend}
          isLoggedIn
          freePlan={false}
          setError={vi.fn()}
          workSpace={null}
        />
      </MemoryRouter>
    );
  });

  const search = screen.getByRole('textbox');
  fireEvent.keyDown(search, { key: 'Enter' });
  expect(search).toHaveAttribute('aria-busy', 'true');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Favorite this page' }));
  });
  expect(save).toHaveBeenCalledWith('biology', 'page');
  const star = () =>
    screen.getByRole('button', { name: 'Remove from favorites' });
  expect(star()).toHaveAttribute('aria-pressed', 'true');

  await act(async () => refresh.resolve([{ ...page, title: 'Cell biology' }]));
  expect(screen.getByText('Cell biology')).toBeVisible();
  expect(search).toHaveAttribute('aria-busy', 'false');
  expect(star()).toHaveAttribute('aria-pressed', 'true');
});
