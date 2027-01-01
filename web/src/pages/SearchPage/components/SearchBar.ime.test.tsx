import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SearchBar from './SearchBar';

function renderSearchBar() {
  const onSearchClicked = vi.fn();
  const onSearchQueryChanged = vi.fn();
  render(
    <SearchBar
      value="photosynthesis"
      onSearchQueryChanged={onSearchQueryChanged}
      onSearchClicked={onSearchClicked}
      inProgress={false}
    />
  );
  return {
    input: screen.getByRole('textbox'),
    onSearchClicked,
    onSearchQueryChanged,
  };
}

describe('Clearing a Notion search', () => {
  it('returns focus to the input after clearing the search', () => {
    const { input, onSearchQueryChanged } = renderSearchBar();
    fireEvent.click(screen.getByRole('button', { name: 'Clear the search' }));
    expect(onSearchQueryChanged).toHaveBeenCalledWith('');
    expect(document.activeElement).toBe(input);
  });

  it('respects composition when clearing with Escape', () => {
    const { input, onSearchQueryChanged } = renderSearchBar();
    fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
    expect(onSearchQueryChanged).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onSearchQueryChanged).toHaveBeenCalledWith('');
  });
});

describe('SearchBar Enter during IME composition', () => {
  it('does not search on an Enter that confirms a composition', () => {
    const { input, onSearchClicked } = renderSearchBar();

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(onSearchClicked).not.toHaveBeenCalled();
  });

  it('does not search on an Enter Safari reports as keyCode 229', () => {
    const { input, onSearchClicked } = renderSearchBar();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });

    expect(onSearchClicked).not.toHaveBeenCalled();
  });

  it('searches on a plain Enter', () => {
    const { input, onSearchClicked } = renderSearchBar();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });

    expect(onSearchClicked).toHaveBeenCalledTimes(1);
  });
});
