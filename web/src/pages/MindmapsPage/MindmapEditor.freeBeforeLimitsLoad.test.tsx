import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import {
  createElement,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

interface FlowNode {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

const fakeFlowInstance = {
  fitView: vi.fn(),
  screenToFlowPosition: (point: { x: number; y: number }) => point,
};

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({
    nodes,
    nodeTypes,
    onInit,
    children,
  }: {
    nodes: FlowNode[];
    nodeTypes: Record<string, ComponentType<Record<string, unknown>>>;
    onInit?: (instance: typeof fakeFlowInstance) => void;
    children?: ReactNode;
  }) => {
    useEffect(() => {
      onInit?.(fakeFlowInstance);
    }, [onInit]);
    return createElement(
      'div',
      { 'data-testid': 'react-flow' },
      nodes.map((node) =>
        createElement(nodeTypes[node.type], {
          key: node.id,
          id: node.id,
          data: node.data,
          selected: false,
        })
      ),
      children
    );
  },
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

const FREE_NODE_LIMIT = 50;

function mapWithNodes(nodeCount: number) {
  return {
    id: 'map-1',
    user_id: 42,
    title: 'Pharmacology',
    data: {
      nodes: Array.from({ length: nodeCount }, (_, index) => ({
        id: `n${index + 1}`,
        label: `Node ${index + 1}`,
        position: { x: index * 10, y: 0 },
      })),
      edges: [],
    },
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  };
}

const storedMap = mapWithNodes(FREE_NODE_LIMIT);
let patchedNodeCounts: number[] = [];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function freeAccountServer(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (method === 'PATCH' && url === '/api/mindmaps/map-1') {
    const body = JSON.parse(String(init?.body)) as {
      data?: { nodes: unknown[] };
    };
    const nodeCount = body.data?.nodes.length ?? 0;
    patchedNodeCounts.push(nodeCount);
    if (nodeCount > FREE_NODE_LIMIT) {
      return Promise.resolve(
        jsonResponse(402, {
          code: 'mindmap_limit',
          message: `Mind map limit reached (${FREE_NODE_LIMIT})`,
        })
      );
    }
    return Promise.resolve(jsonResponse(200, storedMap));
  }
  if (url === '/api/mindmaps/map-1') {
    return Promise.resolve(jsonResponse(200, storedMap));
  }
  if (url === '/api/mindmaps') {
    return new Promise<Response>(() => {});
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

function pasteText(text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { items: [], getData: () => text },
  });
  act(() => {
    document.body.dispatchEvent(event);
  });
}

describe('MindmapEditor for a free account before the limits load', () => {
  beforeEach(() => {
    patchedNodeCounts = [];
    vi.stubGlobal('fetch', vi.fn(freeAccountServer));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds past 50 locally, then shows the unsaved banner on the 402 and keeps the node', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const canvas = await screen.findByTestId('react-flow');
    await waitFor(() => expect(canvas).toHaveTextContent('Node 50'));

    pasteText('Beta blockers');

    await waitFor(
      () => expect(patchedNodeCounts).toEqual([FREE_NODE_LIMIT + 1]),
      { timeout: 3000 }
    );
    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent(
      "This map has more than 50 nodes, so your changes aren't saved."
    );
    expect(canvas).toHaveTextContent('Beta blockers');
  });
});
