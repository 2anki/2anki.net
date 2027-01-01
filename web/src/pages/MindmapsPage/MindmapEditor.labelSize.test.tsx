import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import {
  createElement,
  useCallback,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { MindmapData } from './useMindmap';

const { mockUseMindmapById, mockMutate } = vi.hoisted(() => ({
  mockUseMindmapById: vi.fn(),
  mockMutate: vi.fn(),
}));

vi.mock('./useMindmap', () => ({
  useMindmapById: mockUseMindmapById,
  useMindmapList: () => ({ data: undefined }),
  useUpdateMindmap: () => ({ mutate: mockMutate, mutateAsync: mockMutate }),
  exportMindmap: vi.fn(),
  uploadMindmapImage: vi.fn(),
}));

interface FlowNode {
  id: string;
  type: string;
  data: Record<string, unknown>;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  measured?: { width?: number; height?: number };
}

const MEASURED = { width: 96, height: 36 };

function withMeasured(nodes: FlowNode[]): FlowNode[] {
  return nodes.map((n) =>
    n.measured == null ? { ...n, measured: MEASURED } : n
  );
}

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({
    nodes,
    nodeTypes,
    children,
    onNodeClick,
    onNodeDoubleClick,
    onNodeContextMenu,
    onNodeDragStop,
  }: {
    nodes: FlowNode[];
    nodeTypes: Record<string, ComponentType<Record<string, unknown>>>;
    children?: ReactNode;
    onNodeClick?: (event: MouseEvent, node: FlowNode) => void;
    onNodeDoubleClick?: (event: MouseEvent, node: FlowNode) => void;
    onNodeContextMenu?: (event: MouseEvent, node: FlowNode) => void;
    onNodeDragStop?: () => void;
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
            'data-width': node.width == null ? 'auto' : String(node.width),
            'data-height': node.height == null ? 'auto' : String(node.height),
            onClick: (event: MouseEvent) => onNodeClick?.(event, node),
            onDoubleClick: (event: MouseEvent) =>
              onNodeDoubleClick?.(event, node),
            onContextMenu: (event: MouseEvent) =>
              onNodeContextMenu?.(event, node),
            onDragEnd: () => onNodeDragStop?.(),
          },
          createElement(nodeTypes[node.type], {
            id: node.id,
            data: node.data,
            selected: true,
          })
        )
      ),
      children
    ),
  Controls: () => null,
  Background: () => null,
  Handle: () => null,
  NodeResizer: ({
    isVisible,
    onResizeEnd,
  }: {
    isVisible?: boolean;
    onResizeEnd?: (
      event: unknown,
      params: { width: number; height: number }
    ) => void;
  }) =>
    isVisible === true
      ? createElement(
          'button',
          {
            type: 'button',
            onClick: () => onResizeEnd?.(null, { width: 300, height: 120 }),
          },
          'Resize to 300 by 120'
        )
      : null,
  NodeToolbar: ({ children }: { children?: ReactNode }) =>
    createElement('div', null, children),
  Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
  useNodesState: (initial: FlowNode[]) => {
    const [nodes, setNodes] = useState(initial);
    const setMeasuredNodes = useCallback(
      (next: FlowNode[] | ((current: FlowNode[]) => FlowNode[])) =>
        setNodes((current) =>
          withMeasured(typeof next === 'function' ? next(current) : next)
        ),
      []
    );
    return [nodes, setMeasuredNodes, vi.fn()];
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

function mapWith(data: MindmapData) {
  return {
    id: 'map-1',
    user_id: 42,
    title: 'Pharmacology',
    data,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  };
}

const twoNodeMap: MindmapData = {
  nodes: [
    { id: 'n1', label: 'Atenolol', position: { x: 0, y: 0 } },
    { id: 'n2', label: 'Heart rate', position: { x: 240, y: 80 } },
  ],
  edges: [{ source: 'n1', target: 'n2' }],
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

function lastSavedData(): MindmapData {
  const calls = mockMutate.mock.calls;
  return (calls[calls.length - 1][0] as { data: MindmapData }).data;
}

async function renameNode(nodeId: string, label: string) {
  const node = screen.getByTestId(`node-${nodeId}`);
  fireEvent.click(within(node).getByRole('button', { name: 'Rename' }));
  const renameBox = within(node).getByRole('textbox');
  fireEvent.change(renameBox, { target: { value: label } });
  fireEvent.keyDown(renameBox, { key: 'Enter' });
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
}

describe('MindmapEditor label size', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockMutate.mockReset();
    mockUseMindmapById.mockReturnValue({
      data: mapWith(twoNodeMap),
      isLoading: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pins the measured size while the label is being edited', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const node = screen.getByTestId('node-n1');

    fireEvent.click(within(node).getByRole('button', { name: 'Rename' }));

    expect(node).toHaveAttribute('data-width', '96');
    expect(node).toHaveAttribute('data-height', '36');
  });

  it.each([
    [
      'F2 on the selected node',
      (node: HTMLElement) => {
        fireEvent.click(node);
        fireEvent.keyDown(document, { key: 'F2' });
      },
    ],
    [
      'a double-click on the node',
      (node: HTMLElement) => fireEvent.doubleClick(node),
    ],
    [
      'Rename in the right-click menu',
      (node: HTMLElement) => {
        fireEvent.contextMenu(node);
        fireEvent.click(screen.getByRole('menuitem', { name: /^Rename/ }));
      },
    ],
  ])(
    'lets a node fit its label after a rename started with %s',
    async (_entry, startRename) => {
      const { MindmapEditor } = await import('./MindmapEditor');
      render(createElement(MindmapEditor), { wrapper });
      const node = screen.getByTestId('node-n1');

      startRename(node);
      expect(node).toHaveAttribute('data-width', '96');
      const renameBox = within(node).getByRole('textbox');
      fireEvent.change(renameBox, {
        target: { value: 'Atenolol, a cardioselective beta blocker' },
      });
      fireEvent.keyDown(renameBox, { key: 'Enter' });

      expect(node).toHaveTextContent(
        'Atenolol, a cardioselective beta blocker'
      );
      expect(node).toHaveAttribute('data-width', 'auto');
      expect(node).toHaveAttribute('data-height', 'auto');
    }
  );

  it('lets a node fit its label when the node is double-clicked again during the rename', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const node = screen.getByTestId('node-n1');

    fireEvent.doubleClick(node);
    fireEvent.doubleClick(node);
    const renameBox = within(node).getByRole('textbox');
    fireEvent.change(renameBox, {
      target: { value: 'Atenolol, a cardioselective beta blocker' },
    });
    fireEvent.keyDown(renameBox, { key: 'Enter' });

    expect(node).toHaveAttribute('data-width', 'auto');
    expect(node).toHaveAttribute('data-height', 'auto');
  });

  it('saves a node dragged during a rename without the size pinned for the edit', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const node = screen.getByTestId('node-n1');

    fireEvent.click(within(node).getByRole('button', { name: 'Rename' }));
    fireEvent.dragEnd(node);
    fireEvent.keyDown(within(node).getByRole('textbox'), { key: 'Escape' });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    const saved = lastSavedData().nodes.find((n) => n.id === 'n1');
    expect(saved).toMatchObject({ width: undefined, height: undefined });
  });

  it('lets a node fit its label when the rename box loses focus', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const node = screen.getByTestId('node-n1');

    fireEvent.click(within(node).getByRole('button', { name: 'Rename' }));
    const renameBox = within(node).getByRole('textbox');
    fireEvent.change(renameBox, {
      target: { value: 'Atenolol, a cardioselective beta blocker' },
    });
    fireEvent.blur(renameBox);

    expect(within(node).queryByRole('textbox')).toBeNull();
    expect(node).toHaveAttribute('data-width', 'auto');
    expect(node).toHaveAttribute('data-height', 'auto');
  });

  it('leaves a new child node unsized when its first label is committed', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    fireEvent.click(screen.getByTestId('node-n1'));
    fireEvent.keyDown(document, { key: 'Tab' });

    const canvas = screen.getByTestId('react-flow');
    const renameBox = within(canvas).getByRole('textbox');
    fireEvent.change(renameBox, { target: { value: 'Bradycardia' } });
    fireEvent.keyDown(renameBox, { key: 'Enter' });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    const child = lastSavedData().nodes.find((n) => n.label === 'Bradycardia');
    expect(child).toMatchObject({ width: undefined, height: undefined });
    expect(within(canvas).queryByRole('textbox')).toBeNull();
  });

  it('places a new child below occupied nodes in another branch', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    mockUseMindmapById.mockReturnValue({
      data: mapWith({
        nodes: [
          { id: 'a', label: 'A', position: { x: 0, y: 0 } },
          { id: 'b', label: 'B', position: { x: 0, y: 66 } },
          { id: 'a1', label: 'A1', position: { x: 156, y: 0 } },
          { id: 'b1', label: 'B1', position: { x: 156, y: 66 } },
        ],
        edges: [
          { source: 'a', target: 'a1' },
          { source: 'b', target: 'b1' },
        ],
      }),
    });
    render(createElement(MindmapEditor), { wrapper });
    fireEvent.click(screen.getByTestId('node-a'));
    fireEvent.keyDown(document, { key: 'Tab' });
    const label = screen.getByRole('textbox');
    fireEvent.change(label, { target: { value: 'A2' } });
    fireEvent.keyDown(label, { key: 'Enter' });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    const child = lastSavedData().nodes.find((n) => n.label === 'A2');
    expect(child?.position).toEqual({ x: 156, y: 132 });
  });

  it('lets a node fit its longer label after the edit is committed', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });

    await renameNode('n1', 'Atenolol, a cardioselective beta blocker');

    const node = screen.getByTestId('node-n1');
    expect(node).toHaveTextContent('Atenolol, a cardioselective beta blocker');
    expect(node).toHaveAttribute('data-width', 'auto');
    expect(node).toHaveAttribute('data-height', 'auto');
  });

  it('lets a node fit its label again when the edit is cancelled', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const node = screen.getByTestId('node-n1');

    fireEvent.click(within(node).getByRole('button', { name: 'Rename' }));
    fireEvent.keyDown(within(node).getByRole('textbox'), { key: 'Escape' });

    expect(within(node).queryByRole('textbox')).toBeNull();
    expect(node).toHaveAttribute('data-width', 'auto');
    expect(node).toHaveAttribute('data-height', 'auto');
  });

  it('saves the edited node without a pinned size and leaves the other nodes where they were', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });

    await renameNode('n1', 'Atenolol, a cardioselective beta blocker');

    const saved = lastSavedData();
    expect(saved.nodes).toEqual([
      {
        id: 'n1',
        label: 'Atenolol, a cardioselective beta blocker',
        position: { x: 0, y: 0 },
        width: undefined,
        height: undefined,
        color: null,
        image: undefined,
      },
      {
        id: 'n2',
        label: 'Heart rate',
        position: { x: 240, y: 80 },
        width: undefined,
        height: undefined,
        color: null,
        image: undefined,
      },
    ]);
    expect(saved.edges).toEqual([{ source: 'n1', target: 'n2' }]);
  });

  it('reloads a renamed node at its fitted size', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    const first = render(createElement(MindmapEditor), { wrapper });
    await renameNode('n1', 'Atenolol, a cardioselective beta blocker');
    const saved = lastSavedData();
    first.unmount();

    mockUseMindmapById.mockReturnValue({
      data: mapWith(saved),
      isLoading: false,
    });
    render(createElement(MindmapEditor), { wrapper });

    const node = screen.getByTestId('node-n1');
    expect(node).toHaveTextContent('Atenolol, a cardioselective beta blocker');
    expect(node).toHaveAttribute('data-width', 'auto');
    expect(node).toHaveAttribute('data-height', 'auto');
  });

  it('keeps a size the user set by resizing when the label changes', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const node = screen.getByTestId('node-n1');

    fireEvent.click(
      within(node).getByRole('button', { name: 'Resize to 300 by 120' })
    );
    await renameNode('n1', 'Atenolol, a cardioselective beta blocker');

    expect(node).toHaveAttribute('data-width', '300');
    expect(node).toHaveAttribute('data-height', '120');
    expect(lastSavedData().nodes[0]).toMatchObject({
      width: 300,
      height: 120,
    });
  });

  it('keeps a saved resized size after a rename and a reload', async () => {
    mockUseMindmapById.mockReturnValue({
      data: mapWith({
        ...twoNodeMap,
        nodes: [
          { ...twoNodeMap.nodes[0], width: 300, height: 120 },
          twoNodeMap.nodes[1],
        ],
      }),
      isLoading: false,
    });
    const { MindmapEditor } = await import('./MindmapEditor');
    const first = render(createElement(MindmapEditor), { wrapper });
    await renameNode('n1', 'Atenolol, a cardioselective beta blocker');
    const saved = lastSavedData();
    first.unmount();

    mockUseMindmapById.mockReturnValue({
      data: mapWith(saved),
      isLoading: false,
    });
    render(createElement(MindmapEditor), { wrapper });

    const node = screen.getByTestId('node-n1');
    expect(node).toHaveAttribute('data-width', '300');
    expect(node).toHaveAttribute('data-height', '120');
  });
});
