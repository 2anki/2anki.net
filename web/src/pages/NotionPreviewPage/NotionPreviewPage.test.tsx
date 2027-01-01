import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import NotionPreviewPage from './NotionPreviewPage';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('keeps all example favorites local to the preview', () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter initialEntries={['/dev/notion-preview']}>
      <NotionPreviewPage />
    </MemoryRouter>
  );

  const stars = screen.getAllByRole('button', { name: 'Favorite this page' });
  expect(stars).toHaveLength(3);
  for (const star of stars) {
    fireEvent.click(star);
    expect(star).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(star);
    expect(star).toHaveAttribute('aria-pressed', 'false');
  }
  for (const convert of screen.getAllByRole('button', {
    name: 'Convert to Anki',
  })) {
    expect(convert).toBeDisabled();
  }
  expect(fetchMock).not.toHaveBeenCalled();
});
