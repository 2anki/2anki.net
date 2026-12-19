import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  createElement,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { mockUseMindmapById } = vi.hoisted(() => ({
  mockUseMindmapById: vi.fn(),
}));

vi.mock('./useMindmap', () => ({
  useMindmapById: mockUseMindmapById,
  useMindmapList: () => ({ data: undefined }),
  useUpdateMindmap: () => ({ mutate: vi.fn() }),
  exportMindmap: vi.fn(),
  uploadMindmapImage: vi.fn(),
}));

interface FlowNode {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({
    nodes,
    nodeTypes,
    children,
  }: {
    nodes: FlowNode[];
    nodeTypes: Record<string, ComponentType<Record<string, unknown>>>;
    children?: ReactNode;
  }) =>
    createElement(
      'div',
      { 'data-testid': 'react-flow' },
      nodes.map((node) =>
        createElement(nodeTypes[node.type], {
          key: node.id,
          id: node.id,
          data: node.data,
          selected: true,
        })
      ),
      children
    ),
  Controls: () => null,
  Background: () => null,
  Handle: () => null,
  NodeResizer: () => null,
  NodeToolbar: ({ children }: { children?: ReactNode }) =>
    createElement('div', null, children),
  Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
  useNodesState: (initial: FlowNode[]) => {
    const [nodes, setNodes] = useState(initial);
    return [nodes, setNodes, vi.fn()];
  },
  useEdgesState: (initial: unknown[]) => {
    const [edges, setEdges] = useState(initial);
    return [edges, setEdges, vi.fn()];
  },
  addEdge: vi.fn(),
  ConnectionMode: { Loose: 'loose' },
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

const map = {
  id: 'map-1',
  user_id: 42,
  title: 'Pharmacology',
  data: {
    nodes: [{ id: 'n1', label: 'Atenolol', position: { x: 0, y: 0 } }],
    edges: [],
  },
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

describe('MindmapEditor nodes', () => {
  beforeEach(() => {
    mockUseMindmapById.mockReturnValue({ data: map, isLoading: false });
  });

  it('keeps the rename box, its focus and the typed text when the editor re-renders', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    const { rerender } = render(createElement(MindmapEditor), { wrapper });
    const canvas = screen.getByTestId('react-flow');

    fireEvent.click(within(canvas).getByRole('button', { name: 'Rename' }));
    const renameBox = within(canvas).getByRole('textbox');
    expect(renameBox).toHaveFocus();
    fireEvent.change(renameBox, { target: { value: 'Beta blocker' } });

    await act(async () => {
      rerender(createElement(MindmapEditor));
    });

    const afterRender = within(canvas).getByRole('textbox');
    expect(afterRender).toBe(renameBox);
    expect(afterRender).toHaveFocus();
    expect(afterRender).toHaveValue('Beta blocker');
  });

  it('commits the typed label on Enter through the node toolbar actions', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const canvas = screen.getByTestId('react-flow');

    fireEvent.click(within(canvas).getByRole('button', { name: 'Rename' }));
    const renameBox = within(canvas).getByRole('textbox');
    fireEvent.change(renameBox, { target: { value: 'Beta blocker' } });
    fireEvent.keyDown(renameBox, { key: 'Enter' });

    expect(within(canvas).queryByRole('textbox')).toBeNull();
    expect(canvas).toHaveTextContent('Beta blocker');
  });

  it('deletes the node from its toolbar', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const canvas = screen.getByTestId('react-flow');
    expect(canvas).toHaveTextContent('Atenolol');

    fireEvent.click(within(canvas).getByRole('button', { name: 'Delete' }));

    expect(canvas).not.toHaveTextContent('Atenolol');
  });
});
