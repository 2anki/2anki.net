import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SearchBar from './SearchBar';

function renderSearchBar() {
  const onSearchClicked = vi.fn();
  render(
    <SearchBar
      value="photosynthesis"
      onSearchQueryChanged={vi.fn()}
      onSearchClicked={onSearchClicked}
      inProgress={false}
    />
  );
  return { input: screen.getByRole('textbox'), onSearchClicked };
}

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
