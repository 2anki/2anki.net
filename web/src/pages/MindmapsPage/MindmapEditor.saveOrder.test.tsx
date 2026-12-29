import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  createElement,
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

const SAVE_DEBOUNCE_MS = 800;

function mapWithLabel(label: string) {
  return {
    id: 'map-1',
    user_id: 42,
    title: 'Pharmacology',
    data: {
      nodes: [
        { id: 'n1', label, position: { x: 0, y: 0 } },
        { id: 'n2', label: 'Node 2', position: { x: 10, y: 0 } },
      ],
      edges: [],
    },
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

let storedMap = mapWithLabel('Node 1');
let requestLog: string[] = [];
let patchReply: () => Response | Promise<Response> = () =>
  jsonResponse(200, storedMap);

function fakeServer(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (method === 'PATCH' && url === '/api/mindmaps/map-1') {
    const body = JSON.parse(String(init?.body)) as {
      data: ReturnType<typeof mapWithLabel>['data'];
    };
    const label = body.data.nodes[0].label;
    requestLog.push(`save:${label}`);
    return Promise.resolve(patchReply()).then((response) => {
      if (response.ok) storedMap = { ...storedMap, data: body.data };
      return response;
    });
  }
  if (method === 'POST' && url === '/api/mindmaps/map-1/export') {
    requestLog.push(`export:${storedMap.data.nodes[0].label}`);
    return Promise.resolve(new Response('apkg', { status: 200 }));
  }
  if (url === '/api/mindmaps/map-1') {
    return Promise.resolve(jsonResponse(200, storedMap));
  }
  if (url === '/api/mindmaps') {
    return Promise.resolve(
      jsonResponse(200, {
        maps: [storedMap],
        access: {
          hasUnlimited: true,
          currentCount: 1,
          freeMapLimit: 3,
          maxNodesPerMap: 1000,
          canUpgrade: false,
        },
      })
    );
  }
  return Promise.resolve(jsonResponse(404, {}));
}

let queryClient = new QueryClient();

function wrapper({ children }: { children: ReactNode }) {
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

async function renderLoadedEditor() {
  const { MindmapEditor } = await import('./MindmapEditor');
  render(createElement(MindmapEditor), { wrapper });
  const canvas = await screen.findByTestId('react-flow');
  await waitFor(() => expect(canvas).toHaveTextContent('Node 2'));
  return canvas;
}

function renameFirstNode(canvas: HTMLElement, label: string) {
  fireEvent.click(within(canvas).getAllByRole('button', { name: 'Rename' })[0]);
  const renameBox = within(canvas).getByRole('textbox');
  fireEvent.change(renameBox, { target: { value: label } });
  fireEvent.keyDown(renameBox, { key: 'Enter' });
}

function confirmDownload() {
  fireEvent.click(screen.getAllByRole('button', { name: 'Download deck' })[0]);
  const dialog = screen.getByRole('dialog');
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Download deck' })
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  storedMap = mapWithLabel('Node 1');
  requestLog = [];
  patchReply = () => jsonResponse(200, storedMap);
  vi.stubGlobal('fetch', vi.fn(fakeServer));
  URL.createObjectURL = vi.fn(() => 'blob:deck');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('MindmapEditor save order', () => {
  it('sends a newer save only after the older one in flight settles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const heldFirstSave = deferred<Response>();
    let saveAttempts = 0;
    patchReply = () => {
      saveAttempts += 1;
      return saveAttempts === 1
        ? heldFirstSave.promise
        : jsonResponse(200, storedMap);
    };
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Revision A');
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    await waitFor(() => expect(requestLog).toEqual(['save:Revision A']));
    renameFirstNode(canvas, 'Revision B');
    confirmDownload();
    await vi.advanceTimersByTimeAsync(50);
    expect(requestLog).toEqual(['save:Revision A']);

    heldFirstSave.resolve(jsonResponse(200, mapWithLabel('Revision A')));

    await waitFor(() =>
      expect(requestLog).toEqual([
        'save:Revision A',
        'save:Revision B',
        'export:Revision B',
      ])
    );
  });
});
