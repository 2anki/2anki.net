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

const FREE_NODE_LIMIT = 50;
const SAVE_FAILED_NOTICE =
  "Your latest changes aren't saved. Check your connection, then save again.";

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

let storedMap = mapWithNodes(FREE_NODE_LIMIT + 1);

function accessFor(maxNodesPerMap: number, canUpgrade: boolean) {
  return {
    hasUnlimited: false,
    currentCount: 1,
    freeMapLimit: canUpgrade ? 3 : 25,
    maxNodesPerMap,
    canUpgrade,
  };
}

let access = accessFor(FREE_NODE_LIMIT, true);
let limitsLoaded = true;
let limitsFail = false;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type PatchReply = (nodeCount: number) => Response | Promise<Response>;

function overLimitIs402(nodeCount: number): Response {
  if (nodeCount > access.maxNodesPerMap) {
    return jsonResponse(402, {
      code: 'mindmap_limit',
      message: `Mind map limit reached (${access.maxNodesPerMap})`,
      limit: access.maxNodesPerMap,
    });
  }
  return jsonResponse(200, storedMap);
}

let patchReply: PatchReply = overLimitIs402;
let patchedNodeCounts: number[] = [];
let patchedFirstLabels: string[] = [];
let patchedTitles: string[] = [];

function fakeServer(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (method === 'PATCH' && url === '/api/mindmaps/map-1') {
    const body = JSON.parse(String(init?.body)) as {
      title?: string;
      data?: { nodes: { label: string }[] };
    };
    if (body.data == null) {
      patchedTitles.push(String(body.title));
      return Promise.resolve(jsonResponse(200, storedMap));
    }
    const nodeCount = body.data.nodes.length;
    patchedNodeCounts.push(nodeCount);
    patchedFirstLabels.push(body.data.nodes[0].label);
    return Promise.resolve(patchReply(nodeCount));
  }
  if (url === '/api/mindmaps/map-1') {
    return Promise.resolve(jsonResponse(200, storedMap));
  }
  if (url === '/api/mindmaps') {
    if (limitsFail) {
      return Promise.resolve(jsonResponse(500, { message: 'Internal error' }));
    }
    if (!limitsLoaded) return new Promise<Response>(() => {});
    return Promise.resolve(jsonResponse(200, { maps: [storedMap], access }));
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

async function renderLoadedEditor() {
  const { MindmapEditor } = await import('./MindmapEditor');
  render(createElement(MindmapEditor), { wrapper });
  const canvas = await screen.findByTestId('react-flow');
  const lastNode = `Node ${storedMap.data.nodes.length}`;
  await waitFor(() => expect(canvas).toHaveTextContent(lastNode));
  await waitFor(() =>
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/api/mindmaps',
      expect.anything()
    )
  );
  return canvas;
}

function renameFirstNode(canvas: HTMLElement, label: string) {
  fireEvent.click(within(canvas).getAllByRole('button', { name: 'Rename' })[0]);
  const renameBox = within(canvas).getByRole('textbox');
  fireEvent.change(renameBox, { target: { value: label } });
  fireEvent.keyDown(renameBox, { key: 'Enter' });
}

function setInnerWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
}

describe('MindmapEditor autosave failure on a phone', () => {
  beforeEach(() => {
    access = accessFor(FREE_NODE_LIMIT, true);
    storedMap = mapWithNodes(3);
    limitsLoaded = true;
    limitsFail = false;
    patchedNodeCounts = [];
    patchedFirstLabels = [];
    patchedTitles = [];
    patchReply = () => jsonResponse(500, { message: 'Internal error' });
    vi.stubGlobal('fetch', vi.fn(fakeServer));
    setInnerWidth(375);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setInnerWidth(1024);
  });

  it('shows the save failure notice with an enabled Save again at 375px', async () => {
    const canvas = await renderLoadedEditor();
    expect(screen.getByTestId('editor-mobile-bar')).toBeInTheDocument();

    renameFirstNode(canvas, 'Beta blocker');

    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent(SAVE_FAILED_NOTICE);
    expect(
      within(notice).getByRole('button', { name: 'Save again' })
    ).toBeEnabled();
    expect(patchedNodeCounts).toEqual([3]);
  });

  it('tells a signed-out user to sign in, with a link, when the session has expired (401)', async () => {
    patchReply = () => jsonResponse(401, { message: 'Unauthorized' });
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');

    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent(
      "You're signed out, so your latest changes aren't saved. Sign in, then save again."
    );
    expect(notice).not.toHaveTextContent('connection');
    const signIn = within(notice).getByRole('link', { name: 'Sign in' });
    expect(signIn).toHaveAttribute('href', '/login?redirect=/mindmaps/map-1');
    expect(signIn).toHaveAttribute('target', '_blank');
    expect(
      within(notice).getByRole('button', { name: 'Save again' })
    ).toBeEnabled();
    expect(patchedNodeCounts).toEqual([3]);
  });

  it('clears the signed-out notice when Save again succeeds after signing in', async () => {
    const replies = [
      jsonResponse(401, { message: 'Unauthorized' }),
      jsonResponse(200, storedMap),
    ];
    patchReply = () => replies.shift() ?? jsonResponse(200, storedMap);
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');

    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    fireEvent.click(within(notice).getByRole('button', { name: 'Save again' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(patchedNodeCounts).toEqual([3, 3]);
  });
});
