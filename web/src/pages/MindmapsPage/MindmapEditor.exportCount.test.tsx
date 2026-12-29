import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createElement, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

interface FlowNode {
  id: string;
  type: string;
  data: { label?: string };
}

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({
    nodes,
    children,
  }: {
    nodes: FlowNode[];
    children?: ReactNode;
  }) =>
    createElement(
      'div',
      { 'data-testid': 'react-flow' },
      nodes.map((node) =>
        createElement(
          'span',
          { key: node.id, 'data-testid': 'flow-node' },
          node.data.label
        )
      ),
      children
    ),
  Controls: () => null,
  Background: () => null,
  Handle: () => null,
  NodeResizer: () => null,
  NodeToolbar: () => null,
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

const diamondMap = {
  id: 'map-1',
  user_id: 42,
  title: 'Pharmacology',
  data: {
    nodes: [
      { id: 'a', label: 'A', position: { x: 0, y: 0 } },
      { id: 'b', label: 'B', position: { x: -100, y: 100 } },
      { id: 'c', label: 'C', position: { x: 100, y: 100 } },
      { id: 'd', label: 'D', position: { x: 0, y: 200 } },
    ],
    edges: [
      { id: 'a-b', source: 'a', target: 'b' },
      { id: 'a-c', source: 'a', target: 'c' },
      { id: 'b-d', source: 'b', target: 'd' },
      { id: 'c-d', source: 'c', target: 'd' },
    ],
  },
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

const freeAccess = {
  hasUnlimited: false,
  currentCount: 1,
  freeMapLimit: 3,
  maxNodesPerMap: 50,
  canUpgrade: true,
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fakeServer(input: RequestInfo | URL) {
  const url = String(input);
  if (url === '/api/mindmaps/map-1') {
    return Promise.resolve(jsonResponse(200, diamondMap));
  }
  if (url === '/api/mindmaps') {
    return Promise.resolve(
      jsonResponse(200, { maps: [diamondMap], access: freeAccess })
    );
  }
  return Promise.resolve(jsonResponse(404, {}));
}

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

async function openExportDialog() {
  const { MindmapEditor } = await import('./MindmapEditor');
  render(createElement(MindmapEditor), { wrapper });
  await screen.findByText('D');
  fireEvent.click(screen.getAllByRole('button', { name: /Download deck/ })[0]);
  return screen.getByRole('dialog');
}

describe('MindmapEditor export dialog card count', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(fakeServer));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('counts one cloze card per node before the leaf on every path', async () => {
    const dialog = await openExportDialog();

    fireEvent.click(within(dialog).getByRole('radio', { name: /^Cloze/ }));

    expect(within(dialog).getByText('4 cards')).toBeInTheDocument();
  });

  it('counts one basic card per edge', async () => {
    const dialog = await openExportDialog();

    fireEvent.click(within(dialog).getByRole('radio', { name: /^Basic/ }));

    expect(within(dialog).getByText('4 cards')).toBeInTheDocument();
  });

  it('counts the whole map as one card', async () => {
    const dialog = await openExportDialog();

    fireEvent.click(within(dialog).getByRole('radio', { name: /^Whole map/ }));

    expect(within(dialog).getByText('1 card')).toBeInTheDocument();
  });
});
