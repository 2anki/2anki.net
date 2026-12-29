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
let patchedLabels: string[] = [];
let heldMapReads: Deferred<Response>[] = [];
let holdMapReads = false;
let staleMapReply: ReturnType<typeof mapWithLabel> | null = null;

function releaseHeldReadsWith(map: ReturnType<typeof mapWithLabel>) {
  holdMapReads = false;
  staleMapReply = map;
  for (const read of heldMapReads) read.resolve(jsonResponse(200, map));
}
let patchReply: () => Response | Promise<Response> = () =>
  jsonResponse(200, storedMap);

function fakeServer(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (method === 'PATCH' && url === '/api/mindmaps/map-1') {
    const body = JSON.parse(String(init?.body)) as {
      data: ReturnType<typeof mapWithLabel>['data'];
    };
    storedMap = { ...storedMap, data: body.data };
    const label = body.data.nodes[0].label;
    patchedLabels.push(label);
    staleMapReply = null;
    requestLog.push(`save:${label}`);
    return Promise.resolve(patchReply());
  }
  if (method === 'POST' && url === '/api/mindmaps/map-1/export') {
    requestLog.push('export');
    return Promise.resolve(new Response('apkg', { status: 200 }));
  }
  if (url === '/api/mindmaps/map-1') {
    if (staleMapReply != null) {
      return Promise.resolve(jsonResponse(200, staleMapReply));
    }
    if (holdMapReads) {
      const held = deferred<Response>();
      heldMapReads.push(held);
      return held.promise;
    }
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

function renameNode(canvas: HTMLElement, index: number, label: string) {
  fireEvent.click(
    within(canvas).getAllByRole('button', { name: 'Rename' })[index]
  );
  const renameBox = within(canvas).getByRole('textbox');
  fireEvent.change(renameBox, { target: { value: label } });
  fireEvent.keyDown(renameBox, { key: 'Enter' });
}

function renameFirstNode(canvas: HTMLElement, label: string) {
  renameNode(canvas, 0, label);
}

function cachedFirstLabel(): string | undefined {
  const cached = queryClient.getQueryData<ReturnType<typeof mapWithLabel>>([
    'mindmaps',
    'map-1',
  ]);
  return cached?.data.nodes[0].label;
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
  patchedLabels = [];
  heldMapReads = [];
  holdMapReads = false;
  staleMapReply = null;
  patchReply = () => jsonResponse(200, storedMap);
  vi.stubGlobal('fetch', vi.fn(fakeServer));
  URL.createObjectURL = vi.fn(() => 'blob:deck');
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('MindmapEditor with a refetch that lands behind a newer edit', () => {
  it('keeps the newer label on screen when an older refetch lands', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const canvas = await renderLoadedEditor();

    holdMapReads = true;
    renameFirstNode(canvas, 'Revision A');
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    await waitFor(() => expect(heldMapReads.length).toBeGreaterThan(0));

    renameFirstNode(canvas, 'Revision B');
    releaseHeldReadsWith(mapWithLabel('Revision A'));
    await vi.advanceTimersByTimeAsync(100);
    expect(cachedFirstLabel()).toBe('Revision A');
    await vi.advanceTimersByTimeAsync(100);

    expect(canvas).toHaveTextContent('Revision B');
    expect(canvas).not.toHaveTextContent('Revision A');
  });

  it('does not write the refetched older label back with the next edit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const canvas = await renderLoadedEditor();

    holdMapReads = true;
    renameFirstNode(canvas, 'Revision A');
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    await waitFor(() => expect(heldMapReads.length).toBeGreaterThan(0));

    renameFirstNode(canvas, 'Revision B');
    releaseHeldReadsWith(mapWithLabel('Revision A'));
    await vi.advanceTimersByTimeAsync(100);
    expect(cachedFirstLabel()).toBe('Revision A');
    renameNode(canvas, 1, 'Second node');
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    await waitFor(() => expect(patchedLabels).toHaveLength(2));
    expect(patchedLabels.at(-1)).toBe('Revision B');
  });

  it('takes fresh server labels when nothing is waiting to save', async () => {
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Local');
    await waitFor(() => expect(patchedLabels).toEqual(['Local']), {
      timeout: 3000,
    });
    storedMap = mapWithLabel('Renamed elsewhere');
    await queryClient.invalidateQueries({ queryKey: ['mindmaps', 'map-1'] });

    await waitFor(() => expect(canvas).toHaveTextContent('Renamed elsewhere'));
  });
});

describe('MindmapEditor download right after an edit', () => {
  it('saves the pending edit before it asks for the deck', async () => {
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Edited');
    confirmDownload();

    await waitFor(() => expect(requestLog).toContain('export'));
    expect(requestLog).toEqual(['save:Edited', 'export']);
  });

  it('waits for a save already in flight before it asks for the deck', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const heldSave = deferred<Response>();
    patchReply = () => heldSave.promise;
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Edited');
    await waitFor(() => expect(requestLog).toEqual(['save:Edited']), {
      timeout: 3000,
    });
    confirmDownload();
    await vi.advanceTimersByTimeAsync(50);
    expect(requestLog).toEqual(['save:Edited']);

    heldSave.resolve(jsonResponse(200, storedMap));
    await waitFor(() => expect(requestLog).toEqual(['save:Edited', 'export']));
  });

  it('does not download an older deck when the save fails', async () => {
    patchReply = () => jsonResponse(500, { message: 'Internal error' });
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Edited');
    confirmDownload();

    expect(
      await within(screen.getByRole('dialog')).findByText(
        "Your latest changes aren't saved, so the deck wasn't downloaded. Check your connection, then download again."
      )
    ).toBeInTheDocument();
    expect(requestLog).toEqual(['save:Edited']);
  });

  it('tells a signed-out user to sign in when a download waits on a save that gets a 401', async () => {
    patchReply = () => jsonResponse(401, { message: 'Unauthorized' });
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Edited');
    confirmDownload();

    expect(
      await within(screen.getByRole('dialog')).findByText(
        "You're signed out, so your latest changes aren't saved and the deck wasn't downloaded. Sign in, then download again."
      )
    ).toBeInTheDocument();
    expect(requestLog).toEqual(['save:Edited']);
  });

  it('shows no unsaved-changes error after the download dialog is closed while the save runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const heldSave = deferred<Response>();
    patchReply = () => heldSave.promise;
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Edited');
    confirmDownload();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Cancel',
      })
    );
    heldSave.resolve(jsonResponse(500, { message: 'Internal error' }));
    await vi.advanceTimersByTimeAsync(100);
    expect(requestLog).toEqual(['save:Edited']);

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Download deck' })[0]
    );
    const reopened = screen.getByRole('dialog');
    expect(
      within(reopened).queryByText(/the deck wasn't downloaded/)
    ).toBeNull();
    expect(within(reopened).queryByRole('alert')).toBeNull();
    expect(
      within(reopened).getByRole('button', { name: 'Download deck' })
    ).toBeEnabled();
  });

  it('does not download the deck when the dialog is closed while the save runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const heldSave = deferred<Response>();
    patchReply = () => heldSave.promise;
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Edited');
    confirmDownload();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Cancel',
      })
    );
    heldSave.resolve(jsonResponse(200, storedMap));
    await vi.advanceTimersByTimeAsync(200);

    expect(requestLog).toEqual(['save:Edited']);
    expect(screen.queryByText(/Deck downloaded/)).toBeNull();
  });

  it('does not resend an older failed save over a newer one that landed', async () => {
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
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    heldFirstSave.resolve(jsonResponse(500, { message: 'Internal error' }));
    await waitFor(() =>
      expect(requestLog).toEqual(['save:Revision A', 'save:Revision B'])
    );
    await vi.advanceTimersByTimeAsync(50);

    confirmDownload();

    await waitFor(() => expect(requestLog).toContain('export'));
    expect(requestLog).toEqual([
      'save:Revision A',
      'save:Revision B',
      'export',
    ]);
  });

  it('retries the failed save on the next download and then downloads the deck', async () => {
    let saveAttempts = 0;
    patchReply = () => {
      saveAttempts += 1;
      return saveAttempts === 1
        ? jsonResponse(500, { message: 'Internal error' })
        : jsonResponse(200, storedMap);
    };
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Edited');
    confirmDownload();
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByText(
      "Your latest changes aren't saved, so the deck wasn't downloaded. Check your connection, then download again."
    );
    const downloadButton = within(dialog).getByRole('button', {
      name: 'Download deck',
    });
    await waitFor(() => expect(downloadButton).toBeEnabled());
    fireEvent.click(downloadButton);

    await waitFor(() => expect(requestLog).toContain('export'));
    expect(requestLog).toEqual(['save:Edited', 'save:Edited', 'export']);
    expect(
      await screen.findByText(
        'Deck downloaded. Open it in Anki to start studying.'
      )
    ).toBeInTheDocument();
  });
});
