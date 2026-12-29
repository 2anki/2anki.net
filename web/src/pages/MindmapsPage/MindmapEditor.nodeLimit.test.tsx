import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { createElement, useEffect, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

interface FlowNode {
  id: string;
  type: string;
  data: { label?: string };
}

const fakeFlowInstance = {
  fitView: vi.fn(),
  screenToFlowPosition: (point: { x: number; y: number }) => point,
};

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({
    nodes,
    onInit,
    onNodeClick,
    children,
  }: {
    nodes: FlowNode[];
    onInit?: (instance: typeof fakeFlowInstance) => void;
    onNodeClick?: (event: unknown, node: FlowNode) => void;
    children?: ReactNode;
  }) => {
    useEffect(() => {
      onInit?.(fakeFlowInstance);
    }, [onInit]);
    return createElement(
      'div',
      { 'data-testid': 'react-flow' },
      nodes.map((node) =>
        createElement(
          'button',
          {
            key: node.id,
            type: 'button',
            'data-testid': 'flow-node',
            onClick: (event: unknown) => onNodeClick?.(event, node),
          },
          node.data.label
        )
      ),
      children
    );
  },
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

const FREE_NODE_LIMIT = 50;
const LIMIT_TOAST = '50 nodes reached. Upgrade to add more.';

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

const freeAccess = {
  hasUnlimited: false,
  currentCount: 1,
  freeMapLimit: 3,
  maxNodesPerMap: FREE_NODE_LIMIT,
  canUpgrade: true,
};

const unlimitedAccess = {
  hasUnlimited: true,
  currentCount: 1,
  freeMapLimit: 3,
  maxNodesPerMap: FREE_NODE_LIMIT,
  canUpgrade: false,
};

const SUBSCRIBER_NODE_LIMIT = 250;
const SUBSCRIBER_LIMIT_TOAST =
  '250 nodes reached. Remove a node or start another map.';

const subscriberAccess = {
  hasUnlimited: false,
  currentCount: 1,
  freeMapLimit: 25,
  maxNodesPerMap: SUBSCRIBER_NODE_LIMIT,
  canUpgrade: false,
};

let storedMap = mapWithNodes(FREE_NODE_LIMIT);
let access = freeAccess;
let limitsLoaded = true;
let imageUploads = 0;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function fakeServer(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (method === 'POST' && url === '/api/mindmaps/map-1/images') {
    imageUploads += 1;
    return Promise.resolve(
      jsonResponse(201, {
        url: 'mindmaps/42/map-1/a.png',
        width: 10,
        height: 10,
      })
    );
  }
  if (method === 'PATCH' && url === '/api/mindmaps/map-1') {
    return Promise.resolve(jsonResponse(200, storedMap));
  }
  if (url === '/api/mindmaps/map-1') {
    return Promise.resolve(jsonResponse(200, storedMap));
  }
  if (url === '/api/mindmaps') {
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
  const lastNode = `Node ${storedMap.data.nodes.length}`;
  await screen.findByRole('button', { name: lastNode });
  await waitFor(() =>
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/api/mindmaps',
      expect.anything()
    )
  );
  await act(async () => {
    await Promise.resolve();
  });
}

function nodeCount() {
  return screen.getAllByTestId('flow-node').length;
}

function pasteIntoCanvas(clipboard: { text?: string; image?: File }): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  const items =
    clipboard.image == null
      ? []
      : [
          {
            kind: 'file',
            type: clipboard.image.type,
            getAsFile: () => clipboard.image,
          },
        ];
  Object.defineProperty(event, 'clipboardData', {
    value: { items, getData: () => clipboard.text ?? '' },
  });
  act(() => {
    document.body.dispatchEvent(event);
  });
  return event;
}

function addChildToFirstNode() {
  fireEvent.click(screen.getByRole('button', { name: 'Node 1' }));
  fireEvent.keyDown(document.body, { key: 'Tab' });
}

const pngFile = () => new File(['png'], 'pasted.png', { type: 'image/png' });

describe('MindmapEditor node limit on add and paste', () => {
  beforeEach(() => {
    storedMap = mapWithNodes(FREE_NODE_LIMIT);
    access = freeAccess;
    limitsLoaded = true;
    imageUploads = 0;
    vi.stubGlobal('fetch', vi.fn(fakeServer));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('refuses a node added past the cap with the limit toast for a capped user', async () => {
    await renderLoadedEditor();

    addChildToFirstNode();

    expect(screen.getByRole('status')).toHaveTextContent(LIMIT_TOAST);
    expect(nodeCount()).toBe(FREE_NODE_LIMIT);
  });

  it('adds a node past the free cap with no limit toast for an unlimited user', async () => {
    access = unlimitedAccess;
    await renderLoadedEditor();

    addChildToFirstNode();

    expect(nodeCount()).toBe(FREE_NODE_LIMIT + 1);
    expect(screen.queryByText(LIMIT_TOAST)).toBeNull();
  });

  it('refuses pasted text past the cap with the limit toast for a capped user', async () => {
    await renderLoadedEditor();

    const paste = pasteIntoCanvas({ text: 'Beta blockers' });

    expect(screen.getByRole('status')).toHaveTextContent(LIMIT_TOAST);
    expect(nodeCount()).toBe(FREE_NODE_LIMIT);
    expect(screen.queryByRole('button', { name: 'Beta blockers' })).toBeNull();
    expect(paste.defaultPrevented).toBe(true);
  });

  it('refuses a pasted image past the cap without uploading it for a capped user', async () => {
    await renderLoadedEditor();

    const paste = pasteIntoCanvas({ image: pngFile() });

    expect(screen.getByRole('status')).toHaveTextContent(LIMIT_TOAST);
    expect(nodeCount()).toBe(FREE_NODE_LIMIT);
    expect(imageUploads).toBe(0);
    expect(paste.defaultPrevented).toBe(true);
  });

  it('refuses a dropped image past the cap without uploading it for a capped user', async () => {
    await renderLoadedEditor();

    fireEvent.drop(screen.getAllByTestId('flow-node')[0], {
      dataTransfer: { files: [pngFile()], types: ['Files'] },
    });

    expect(screen.getByRole('status')).toHaveTextContent(LIMIT_TOAST);
    expect(nodeCount()).toBe(FREE_NODE_LIMIT);
    expect(imageUploads).toBe(0);
  });

  it('uploads a dropped image as a node under the cap', async () => {
    storedMap = mapWithNodes(FREE_NODE_LIMIT - 1);
    await renderLoadedEditor();

    fireEvent.drop(screen.getAllByTestId('flow-node')[0], {
      dataTransfer: { files: [pngFile()], types: ['Files'] },
    });

    await waitFor(() => expect(imageUploads).toBe(1));
    expect(screen.queryByText(LIMIT_TOAST)).toBeNull();
  });

  it('adds pasted text as a node under the cap', async () => {
    storedMap = mapWithNodes(FREE_NODE_LIMIT - 1);
    await renderLoadedEditor();

    pasteIntoCanvas({ text: 'Beta blockers' });

    expect(
      screen.getByRole('button', { name: 'Beta blockers' })
    ).toBeInTheDocument();
    expect(nodeCount()).toBe(FREE_NODE_LIMIT);
    expect(screen.queryByText(LIMIT_TOAST)).toBeNull();
  });

  it('uploads a pasted image as a node under the cap', async () => {
    storedMap = mapWithNodes(FREE_NODE_LIMIT - 1);
    await renderLoadedEditor();

    pasteIntoCanvas({ image: pngFile() });

    expect(nodeCount()).toBe(FREE_NODE_LIMIT);
    await waitFor(() => expect(imageUploads).toBe(1));
    expect(screen.queryByText(LIMIT_TOAST)).toBeNull();
  });

  it('adds pasted text past the free cap with no limit toast for an unlimited user', async () => {
    access = unlimitedAccess;
    await renderLoadedEditor();

    pasteIntoCanvas({ text: 'Beta blockers' });

    expect(
      screen.getByRole('button', { name: 'Beta blockers' })
    ).toBeInTheDocument();
    expect(nodeCount()).toBe(FREE_NODE_LIMIT + 1);
    expect(screen.queryByText(LIMIT_TOAST)).toBeNull();
  });

  it('refuses pasted text past the subscriber cap with the limit toast', async () => {
    access = subscriberAccess;
    storedMap = mapWithNodes(SUBSCRIBER_NODE_LIMIT);
    await renderLoadedEditor();

    pasteIntoCanvas({ text: 'Beta blockers' });

    expect(screen.getByRole('status')).toHaveTextContent(
      SUBSCRIBER_LIMIT_TOAST
    );
    expect(nodeCount()).toBe(SUBSCRIBER_NODE_LIMIT);
  });

  it('refuses a node added past the subscriber cap without offering an upgrade', async () => {
    access = subscriberAccess;
    storedMap = mapWithNodes(SUBSCRIBER_NODE_LIMIT);
    await renderLoadedEditor();

    addChildToFirstNode();

    expect(screen.getByRole('status')).toHaveTextContent(
      SUBSCRIBER_LIMIT_TOAST
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('Upgrade');
    expect(nodeCount()).toBe(SUBSCRIBER_NODE_LIMIT);
  });

  it('adds pasted text past the free cap for a subscriber', async () => {
    access = subscriberAccess;
    await renderLoadedEditor();

    pasteIntoCanvas({ text: 'Beta blockers' });

    expect(nodeCount()).toBe(FREE_NODE_LIMIT + 1);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('MindmapEditor node limit before the limits have loaded', () => {
  beforeEach(() => {
    storedMap = mapWithNodes(FREE_NODE_LIMIT);
    access = freeAccess;
    limitsLoaded = false;
    imageUploads = 0;
    vi.stubGlobal('fetch', vi.fn(fakeServer));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('adds pasted text past the free cap with no limit toast', async () => {
    await renderLoadedEditor();

    pasteIntoCanvas({ text: 'Beta blockers' });

    expect(
      screen.getByRole('button', { name: 'Beta blockers' })
    ).toBeInTheDocument();
    expect(nodeCount()).toBe(FREE_NODE_LIMIT + 1);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('uploads a pasted image past the free cap with no limit toast', async () => {
    await renderLoadedEditor();

    pasteIntoCanvas({ image: pngFile() });

    expect(nodeCount()).toBe(FREE_NODE_LIMIT + 1);
    await waitFor(() => expect(imageUploads).toBe(1));
    expect(screen.queryByText(LIMIT_TOAST)).toBeNull();
  });

  it('uploads a dropped image past the free cap with no limit toast', async () => {
    await renderLoadedEditor();

    fireEvent.drop(screen.getAllByTestId('flow-node')[0], {
      dataTransfer: { files: [pngFile()], types: ['Files'] },
    });

    await waitFor(() => expect(imageUploads).toBe(1));
    expect(screen.queryByText(LIMIT_TOAST)).toBeNull();
  });

  it.each([
    ['a child node with Tab', addChildToFirstNode],
    [
      'a sibling node with Enter',
      () => {
        fireEvent.click(screen.getByRole('button', { name: 'Node 1' }));
        fireEvent.keyDown(document.body, { key: 'Enter' });
      },
    ],
    [
      'a node with a canvas double-click',
      () => fireEvent.doubleClick(screen.getByTestId('react-flow')),
    ],
  ])('adds %s past the free cap with no limit toast', async (_label, add) => {
    await renderLoadedEditor();

    add();

    expect(nodeCount()).toBe(FREE_NODE_LIMIT + 1);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
