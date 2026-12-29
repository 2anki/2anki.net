import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const navigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );
  return { ...actual, useNavigate: () => navigate };
});

import { DocsSearch } from './DocsSearch';

function renderSearchWithQuery(onClose = vi.fn()) {
  render(
    <MemoryRouter>
      <DocsSearch isOpen onClose={onClose} />
    </MemoryRouter>
  );
  const input = screen.getByLabelText('Search the docs');
  fireEvent.change(input, { target: { value: 'image occlusion' } });
  return input;
}

describe('DocsSearch Enter during IME composition', () => {
  beforeEach(() => {
    navigate.mockClear();
  });

  it('does not open a result on an Enter that confirms a composition', () => {
    const onClose = vi.fn();
    const input = renderSearchWithQuery(onClose);

    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });

    expect(navigate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not open a result on an Enter Safari reports as keyCode 229', () => {
    const onClose = vi.fn();
    const input = renderSearchWithQuery(onClose);

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });

    expect(navigate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('opens the selected result on a plain Enter', () => {
    const input = renderSearchWithQuery();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });

    expect(navigate).toHaveBeenCalledWith(
      '/documentation/cards/image-occlusion/'
    );
  });
});
