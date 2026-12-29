import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockNavigate, mockDelete, mockUseMindmapList, mockCreate, mockTrack } =
  vi.hoisted(() => ({
    mockNavigate: vi.fn(),
    mockDelete: vi.fn(),
    mockUseMindmapList: vi.fn(),
    mockCreate: vi.fn(),
    mockTrack: vi.fn(),
  }));

vi.mock('../../lib/analytics/track', () => ({ track: mockTrack }));

vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('./useMindmap', () => ({
  useMindmapList: () => mockUseMindmapList(),
  useCreateMindmap: () => ({ mutateAsync: mockCreate }),
  useDeleteMindmap: () => ({ mutateAsync: mockDelete }),
}));

import { MindmapList } from './MindmapList';

const access = {
  hasUnlimited: true,
  currentCount: 1,
  freeMapLimit: 3,
  maxNodesPerMap: 50,
};

describe('MindmapList', () => {
  beforeEach(() => {
    mockNavigate.mockClear();
    mockDelete.mockReset();
    mockDelete.mockResolvedValue(undefined);
    mockCreate.mockReset();
    mockTrack.mockClear();
    mockUseMindmapList.mockReturnValue({
      data: { maps: [{ id: 'm1', title: 'Cardiology' }], access },
      isLoading: false,
    });
  });

  it('renders the open and delete controls as separate, non-nested buttons', () => {
    render(<MindmapList />);
    const openBtn = screen.getByRole('button', { name: 'Cardiology' });
    const deleteBtn = screen.getByRole('button', { name: 'Delete map' });
    expect(deleteBtn.tagName).toBe('BUTTON');
    expect(openBtn).not.toContainElement(deleteBtn);
  });

  it('opens the map when the open button is clicked', () => {
    render(<MindmapList />);
    fireEvent.click(screen.getByRole('button', { name: 'Cardiology' }));
    expect(mockNavigate).toHaveBeenCalledWith('/mindmaps/m1');
  });

  it('asks for confirmation instead of deleting on the first click', () => {
    render(<MindmapList />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete map' }));
    expect(mockDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete?' })).toHaveFocus();
  });

  it('deletes the map without navigating once the delete is confirmed', async () => {
    render(<MindmapList />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete map' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete?' }));
    });
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith('m1');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('makes no removal request and returns focus when cancelled', () => {
    render(<MindmapList />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete map' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete map' })).toHaveFocus();
  });

  it('makes no removal request when dismissed with Escape', () => {
    render(<MindmapList />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete map' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Delete?' }), {
      key: 'Escape',
    });
    expect(mockDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Delete map' })).toHaveFocus();
  });

  it('keeps the map and says so when the delete fails', async () => {
    mockDelete.mockRejectedValue(new Error('Deleting the mind map failed'));
    render(<MindmapList />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete map' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete?' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Couldn't delete that map. It's still here. Try again in a moment."
    );
    expect(screen.getByRole('button', { name: 'Delete map' })).toBeVisible();
  });

  it('records mindmap_created once a new map exists', async () => {
    mockCreate.mockResolvedValue({ id: 'm2' });
    render(<MindmapList />);
    fireEvent.click(screen.getByRole('button', { name: 'New map' }));
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/mindmaps/m2')
    );
    expect(mockTrack).toHaveBeenCalledTimes(1);
    expect(mockTrack).toHaveBeenCalledWith('mindmap_created');
  });

  it('does not record mindmap_created when the free map limit blocks the click', () => {
    mockUseMindmapList.mockReturnValue({
      data: {
        maps: [],
        access: { ...access, hasUnlimited: false, currentCount: 3 },
      },
      isLoading: false,
    });
    render(
      <MemoryRouter>
        <MindmapList />
      </MemoryRouter>
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'New map' })[0]);
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockTrack).not.toHaveBeenCalled();
  });
});

describe('MindmapList Hotjar suppression', () => {
  it('suppresses the map titles', () => {
    mockUseMindmapList.mockReturnValue({
      data: { maps: [{ id: 'm1', title: 'synthetic-map' }], access },
      isLoading: false,
    });
    render(<MindmapList />);

    expect(
      screen.getByText('synthetic-map').closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('keeps map titles out of labels and tooltips', () => {
    mockUseMindmapList.mockReturnValue({
      data: { maps: [{ id: 'm1', title: 'synthetic-map' }], access },
      isLoading: false,
    });
    render(<MindmapList />);

    expect(
      screen.getByRole('button', {
        name: 'Delete map',
        description: 'synthetic-map',
      })
    ).toHaveAttribute('aria-describedby', 'mindmap-name-m1');
    expect(
      document.querySelector(
        '[title*="synthetic"], [aria-label*="synthetic"], [alt*="synthetic"]'
      )
    ).toBeNull();
  });
});
