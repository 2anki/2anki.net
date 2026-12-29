import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  createElement,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../../lib/i18n';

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
    onNodeContextMenu,
  }: {
    nodes: FlowNode[];
    nodeTypes: Record<string, ComponentType<Record<string, unknown>>>;
    children?: ReactNode;
    onNodeContextMenu?: (event: MouseEvent, node: FlowNode) => void;
  }) =>
    createElement(
      'div',
      { 'data-testid': 'react-flow' },
      nodes.map((node) =>
        createElement(
          'div',
          {
            key: node.id,
            'data-testid': `node-${node.id}`,
            onContextMenu: (event: MouseEvent) =>
              onNodeContextMenu?.(event, node),
          },
          createElement(nodeTypes[node.type], {
            id: node.id,
            data: node.data,
            selected: false,
          })
        )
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

const twoNodeMap = {
  id: 'map-1',
  user_id: 42,
  title: 'Pharmacology',
  data: {
    nodes: [
      { id: 'n1', label: 'Atenolol', position: { x: 0, y: 0 } },
      { id: 'n2', label: 'Heart rate', position: { x: 240, y: 80 } },
    ],
    edges: [{ source: 'n1', target: 'n2' }],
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

describe('MindmapEditor node menu key names', () => {
  beforeEach(() => {
    mockUseMindmapById.mockReturnValue({ data: twoNodeMap, isLoading: false });
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('prints the German delete key name in the node menu', async () => {
    await i18n.changeLanguage('de');
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });

    fireEvent.contextMenu(screen.getByTestId('node-n1'));

    const deleteItem = screen.getByRole('menuitem', { name: /^Löschen/ });
    expect(deleteItem).toHaveTextContent('Rücktaste');
    expect(deleteItem).not.toHaveTextContent('Backspace');
  });
});
