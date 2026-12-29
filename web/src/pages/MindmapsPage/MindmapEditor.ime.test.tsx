import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { mockUseMindmapById, mockUseUpdateMindmap } = vi.hoisted(() => ({
  mockUseMindmapById: vi.fn(),
  mockUseUpdateMindmap: vi.fn(),
}));

vi.mock('./useMindmap', async (importActual) => ({
  MindmapExportRefusedError: (
    await importActual<typeof import('./useMindmap')>()
  ).MindmapExportRefusedError,
  useMindmapById: mockUseMindmapById,
  useMindmapList: () => ({ data: undefined }),
  useUpdateMindmap: mockUseUpdateMindmap,
  exportMindmap: vi.fn(),
  uploadMindmapImage: vi.fn(),
}));

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({ children }: { children?: ReactNode }) =>
    createElement('div', { 'data-testid': 'react-flow' }, children),
  Controls: () => null,
  Background: () => null,
  useNodesState: () => [[], vi.fn(), vi.fn()],
  useEdgesState: () => [[], vi.fn(), vi.fn()],
  addEdge: vi.fn(),
  ConnectionMode: { Loose: 'loose' },
}));

function MockGraph() {
  return {
    setDefaultEdgeLabel: vi.fn(),
    setGraph: vi.fn(),
    setNode: vi.fn(),
    setEdge: vi.fn(),
    node: vi.fn().mockReturnValue({ x: 0, y: 0 }),
  };
}

vi.mock('dagre', () => ({
  default: {
    graphlib: { Graph: MockGraph },
    layout: vi.fn(),
  },
}));

vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>(
      'react-router-dom'
    );
  return {
    ...actual,
    useParams: () => ({ id: 'map-1' }),
    useNavigate: () => vi.fn(),
  };
});

const baseMap = {
  id: 'map-1',
  user_id: 42,
  title: 'Test map',
  data: { nodes: [], edges: [] },
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(
      MemoryRouter,
      { initialEntries: ['/mindmaps/map-1'] },
      createElement(
        Routes,
        null,
        createElement(Route, { path: '/mindmaps/:id', element: children })
      )
    )
  );
}

async function renderAndTypeTitle() {
  const { MindmapEditor } = await import('./MindmapEditor');
  render(createElement(MindmapEditor), { wrapper });
  const title = screen.getByRole('heading', { name: 'Test map' });
  title.focus();
  title.innerText = 'Renamed map';
  return title;
}

describe('MindmapEditor title Enter during IME composition', () => {
  let mutate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mutate = vi.fn();
    mockUseMindmapById.mockReturnValue({ data: baseMap, isLoading: false });
    mockUseUpdateMindmap.mockReturnValue({ mutate });
  });

  it('keeps editing the title on an Enter that confirms a composition', async () => {
    const title = await renderAndTypeTitle();

    fireEvent.keyDown(title, { key: 'Enter', isComposing: true });

    expect(document.activeElement).toBe(title);
    expect(mutate).not.toHaveBeenCalled();
  });

  it('keeps editing the title on an Enter Safari reports as keyCode 229', async () => {
    const title = await renderAndTypeTitle();

    fireEvent.keyDown(title, { key: 'Enter', keyCode: 229 });

    expect(document.activeElement).toBe(title);
    expect(mutate).not.toHaveBeenCalled();
  });

  it('saves the title on a plain Enter', async () => {
    const title = await renderAndTypeTitle();

    fireEvent.keyDown(title, { key: 'Enter', keyCode: 13 });

    expect(document.activeElement).not.toBe(title);
    expect(mutate).toHaveBeenCalledWith({ title: 'Renamed map' });
  });
});
