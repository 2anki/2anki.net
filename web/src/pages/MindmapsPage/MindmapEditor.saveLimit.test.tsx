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
const SAVE_DEBOUNCE_MS = 800;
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

const SUBSCRIBER_NODE_LIMIT = 250;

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

function overLimitIs402WithoutCap(nodeCount: number): Response {
  if (nodeCount > access.maxNodesPerMap) {
    return jsonResponse(402, {
      code: 'mindmap_limit',
      message: `Mind map limit reached (${access.maxNodesPerMap})`,
    });
  }
  return jsonResponse(200, storedMap);
}

let patchReply: PatchReply = overLimitIs402;
let patchedNodeCounts: number[] = [];
let patchedFirstLabels: string[] = [];
let patchedTitles: string[] = [];
let exportRequests = 0;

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
  if (method === 'POST' && url === '/api/mindmaps/map-1/export') {
    exportRequests += 1;
    return Promise.resolve(new Response('apkg', { status: 200 }));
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

function waitPastTheSaveDebounce() {
  return vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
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

function confirmDownload() {
  fireEvent.click(screen.getAllByRole('button', { name: 'Download deck' })[0]);
  const dialog = screen.getByRole('dialog');
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Download deck' })
  );
}

const UNSAVED_CHANGES_ERROR =
  "Your latest changes aren't saved, so the deck wasn't downloaded. Check your connection, then download again.";

describe('MindmapEditor autosave over the node limit', () => {
  beforeEach(() => {
    access = accessFor(FREE_NODE_LIMIT, true);
    storedMap = mapWithNodes(FREE_NODE_LIMIT + 1);
    limitsLoaded = true;
    limitsFail = false;
    patchReply = overLimitIs402;
    patchedNodeCounts = [];
    patchedTitles = [];
    exportRequests = 0;
    vi.stubGlobal('fetch', vi.fn(fakeServer));
    URL.createObjectURL = vi.fn(() => 'blob:deck');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says the changes are not saved and links to the upgrade page on a 402', async () => {
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');

    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent(
      "This map has more than 50 nodes, so your changes aren't saved. Delete nodes to save again."
    );
    expect(
      within(notice).getByRole('link', { name: 'Upgrade' })
    ).toHaveAttribute('href', '/pricing/?source=mindmap-limit');
  });

  it('names the subscriber cap and offers no upgrade link to a subscriber', async () => {
    access = accessFor(SUBSCRIBER_NODE_LIMIT, false);
    storedMap = mapWithNodes(SUBSCRIBER_NODE_LIMIT + 1);
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');

    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent(
      "This map has more than 250 nodes, so your changes aren't saved."
    );
    expect(within(notice).queryByRole('link')).toBeNull();
  });

  it.each([
    {
      population: 'subscriber',
      limitsState: 'have failed',
      cap: SUBSCRIBER_NODE_LIMIT,
    },
    {
      population: 'subscriber',
      limitsState: 'are still loading',
      cap: SUBSCRIBER_NODE_LIMIT,
    },
    { population: 'free', limitsState: 'have failed', cap: FREE_NODE_LIMIT },
  ])(
    'names the $population cap from the 402 when the limits $limitsState',
    async ({ limitsState, cap }) => {
      limitsFail = limitsState === 'have failed';
      limitsLoaded = false;
      access = accessFor(cap, cap === FREE_NODE_LIMIT);
      storedMap = mapWithNodes(cap + 1);
      const canvas = await renderLoadedEditor();

      renameFirstNode(canvas, 'Beta blocker');

      const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
      expect(notice).toHaveTextContent(
        `This map has more than ${cap} nodes, so your changes aren't saved.`
      );
    }
  );

  it('falls back to the free cap when the limits failed and the 402 names no cap', async () => {
    limitsFail = true;
    patchReply = overLimitIs402WithoutCap;
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');

    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent(
      "This map has more than 50 nodes, so your changes aren't saved."
    );
  });

  it('still saves a title rename while the map is over the limit', async () => {
    const canvas = await renderLoadedEditor();
    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });

    const title = screen.getAllByTitle('Click to rename')[0];
    title.innerText = 'Cardiology';
    fireEvent.blur(title);

    await waitFor(() => expect(patchedTitles).toEqual(['Cardiology']));
  });

  it('keeps an unsaved label on screen when the map is fetched again after a title rename while over the limit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const mapFetchCount = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, init]) =>
            String(url) === '/api/mindmaps/map-1' &&
            (init?.method ?? 'GET') === 'GET'
        ).length;
    const canvas = await renderLoadedEditor();
    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });
    const fetchesBeforeRename = mapFetchCount();

    const title = screen.getAllByTitle('Click to rename')[0];
    storedMap = { ...storedMap, title: 'Cardiology' };
    title.innerText = 'Cardiology';
    fireEvent.blur(title);

    await waitFor(() => expect(patchedTitles).toEqual(['Cardiology']));
    await waitFor(() =>
      expect(mapFetchCount()).toBeGreaterThan(fetchesBeforeRename)
    );
    await waitPastTheSaveDebounce();

    expect(canvas).toHaveTextContent('Beta blocker');
  });

  it('downloads the saved map while saves are blocked by the node limit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const canvas = await renderLoadedEditor();
    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });
    renameFirstNode(canvas, 'Beta blocker 2');

    confirmDownload();

    await waitFor(() => expect(exportRequests).toBe(1));
    expect(patchedNodeCounts).toEqual([51]);
    expect(screen.queryByText(UNSAVED_CHANGES_ERROR)).toBeNull();
  });

  it('keeps the unsaved edit in the editor after a 402', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');
    await waitFor(() => expect(patchedNodeCounts).toEqual([51]), {
      timeout: 3000,
    });
    await waitPastTheSaveDebounce();

    expect(canvas).toHaveTextContent('Beta blocker');
  });

  it('sends no more saves while the map is still over the limit', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });
    renameFirstNode(canvas, 'Beta blocker 2');
    await waitPastTheSaveDebounce();

    expect(patchedNodeCounts).toEqual([51]);
    expect(canvas).toHaveTextContent('Beta blocker 2');
  });

  it('saves again and clears the notice once nodes are deleted back under the limit', async () => {
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });
    fireEvent.click(
      within(canvas).getAllByRole('button', { name: 'Delete' })[1]
    );

    await waitFor(() => expect(patchedNodeCounts).toEqual([51, 50]), {
      timeout: 3000,
    });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(canvas).toHaveTextContent('Beta blocker');
  });

  it('saves again over the old cap once the user has upgraded to unlimited', async () => {
    patchReply = (nodeCount) => {
      if (access.hasUnlimited) {
        return jsonResponse(200, storedMap);
      }
      const refused = overLimitIs402(nodeCount);
      access = { ...access, hasUnlimited: true, canUpgrade: false };
      return refused;
    };
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');
    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    await waitFor(() =>
      expect(within(notice).queryByRole('link', { name: 'Upgrade' })).toBeNull()
    );
    renameFirstNode(canvas, 'Beta blocker 2');

    await waitFor(() => expect(patchedNodeCounts).toEqual([51, 51]), {
      timeout: 3000,
    });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('saves again under the subscriber cap after a 402 while the limits have not loaded', async () => {
    limitsLoaded = false;
    access = accessFor(SUBSCRIBER_NODE_LIMIT, false);
    storedMap = mapWithNodes(SUBSCRIBER_NODE_LIMIT + 1);
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });
    fireEvent.click(
      within(canvas).getAllByRole('button', { name: 'Delete' })[1]
    );

    await waitFor(
      () =>
        expect(patchedNodeCounts).toEqual([
          SUBSCRIBER_NODE_LIMIT + 1,
          SUBSCRIBER_NODE_LIMIT,
        ]),
      { timeout: 3000 }
    );
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  }, 10000);

  it('swaps the limit notice for the save failure notice when the save back under the limit fails with a 500', async () => {
    patchReply = (nodeCount) =>
      nodeCount > access.maxNodesPerMap
        ? overLimitIs402(nodeCount)
        : jsonResponse(500, { message: 'Internal error' });
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });
    fireEvent.click(
      within(canvas).getAllByRole('button', { name: 'Delete' })[1]
    );

    await waitFor(() => expect(patchedNodeCounts).toEqual([51, 50]), {
      timeout: 3000,
    });
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(SAVE_FAILED_NOTICE)
    );
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(canvas).toHaveTextContent('Beta blocker');
  });

  it.each([
    ['a 500', () => jsonResponse(500, { message: 'Internal error' })],
    ['a network failure', () => Promise.reject(new TypeError('offline'))],
  ])(
    'keeps saving on the next edit after %s, without the limit notice',
    async (_label, firstReply) => {
      let calls = 0;
      patchReply = (nodeCount) => {
        calls += 1;
        return calls === 1 ? firstReply() : overLimitIs402(nodeCount);
      };
      storedMap = mapWithNodes(FREE_NODE_LIMIT);
      const { MindmapEditor } = await import('./MindmapEditor');
      render(createElement(MindmapEditor), { wrapper });
      const canvas = await screen.findByTestId('react-flow');
      await waitFor(() => expect(canvas).toHaveTextContent('Node 50'));

      renameFirstNode(canvas, 'First try');
      await waitFor(() => expect(patchedNodeCounts).toEqual([50]), {
        timeout: 3000,
      });
      renameFirstNode(canvas, 'Second try');

      await waitFor(() => expect(patchedNodeCounts).toEqual([50, 50]), {
        timeout: 3000,
      });
      expect(screen.queryByRole('alert')).toBeNull();
    }
  );
});

describe('MindmapEditor autosave failure', () => {
  beforeEach(() => {
    access = accessFor(FREE_NODE_LIMIT, true);
    storedMap = mapWithNodes(3);
    limitsLoaded = true;
    limitsFail = false;
    patchedNodeCounts = [];
    patchedFirstLabels = [];
    patchedTitles = [];
    vi.stubGlobal('fetch', vi.fn(fakeServer));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    ['a 500', () => jsonResponse(500, { message: 'Internal error' })],
    ['a network failure', () => Promise.reject(new TypeError('offline'))],
  ])(
    'says the changes are not saved and keeps the edit after %s',
    async (_label, failure) => {
      patchReply = failure;
      const canvas = await renderLoadedEditor();

      renameFirstNode(canvas, 'Beta blocker');

      const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
      expect(notice).toHaveTextContent(SAVE_FAILED_NOTICE);
      expect(
        within(notice).getByRole('button', { name: 'Save again' })
      ).toBeEnabled();
      expect(canvas).toHaveTextContent('Beta blocker');
    }
  );

  it('saves the latest version and clears the notice on Save again', async () => {
    patchReply = () => jsonResponse(500, { message: 'Internal error' });
    const canvas = await renderLoadedEditor();
    renameFirstNode(canvas, 'Beta blocker');
    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    renameFirstNode(canvas, 'Beta blocker 2');

    patchReply = () => jsonResponse(200, storedMap);
    fireEvent.click(within(notice).getByRole('button', { name: 'Save again' }));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(patchedFirstLabels).toEqual(['Beta blocker', 'Beta blocker 2']);
  });

  it.each([500, 401])(
    'keeps an unsaved label on screen when the map is fetched again after a %i save',
    async (status) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      patchReply = () => jsonResponse(status, { message: 'Save failed' });
      const mapFetchCount = () =>
        vi
          .mocked(fetch)
          .mock.calls.filter(
            ([url, init]) =>
              String(url) === '/api/mindmaps/map-1' &&
              (init?.method ?? 'GET') === 'GET'
          ).length;
      const canvas = await renderLoadedEditor();
      renameFirstNode(canvas, 'Beta blocker');
      await waitFor(() => expect(patchedFirstLabels).toEqual(['Beta blocker']));
      await screen.findByRole('alert', {}, { timeout: 3000 });
      const fetchesBeforeRename = mapFetchCount();

      const title = screen.getAllByTitle('Click to rename')[0];
      storedMap = { ...storedMap, title: 'Cardiology' };
      title.innerText = 'Cardiology';
      fireEvent.blur(title);

      await waitFor(() => expect(patchedTitles).toEqual(['Cardiology']));
      await waitFor(() =>
        expect(mapFetchCount()).toBeGreaterThan(fetchesBeforeRename)
      );
      await waitPastTheSaveDebounce();

      expect(canvas).toHaveTextContent('Beta blocker');
    }
  );
});

describe('MindmapEditor autosave over the link limit', () => {
  const TOO_MANY_LINKS_NOTICE =
    "This map has more edges than its nodes allow (4 per node), so your changes aren't saved. Delete edges to save again.";

  function tooManyLinks(): Response {
    return jsonResponse(400, {
      code: 'mindmap_too_many_links',
      message: 'Mind map has too many links',
    });
  }

  beforeEach(() => {
    access = accessFor(FREE_NODE_LIMIT, true);
    storedMap = mapWithNodes(3);
    limitsLoaded = true;
    limitsFail = false;
    patchReply = tooManyLinks;
    patchedNodeCounts = [];
    patchedTitles = [];
    exportRequests = 0;
    vi.stubGlobal('fetch', vi.fn(fakeServer));
    URL.createObjectURL = vi.fn(() => 'blob:deck');
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('says the changes are not saved when the save is refused for its links', async () => {
    const canvas = await renderLoadedEditor();

    renameFirstNode(canvas, 'Beta blocker');

    const notice = await screen.findByRole('alert', {}, { timeout: 3000 });
    expect(notice).toHaveTextContent(TOO_MANY_LINKS_NOTICE);
    expect(within(notice).queryByRole('link')).toBeNull();
    expect(canvas).toHaveTextContent('Beta blocker');
  });

  it('downloads the saved map after a save is refused for its links', async () => {
    const canvas = await renderLoadedEditor();
    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });

    confirmDownload();

    await waitFor(() => expect(exportRequests).toBe(1));
    expect(screen.queryByText(UNSAVED_CHANGES_ERROR)).toBeNull();
  });

  it('clears the link notice once a save goes through', async () => {
    const canvas = await renderLoadedEditor();
    renameFirstNode(canvas, 'Beta blocker');
    await screen.findByRole('alert', {}, { timeout: 3000 });

    patchReply = () => jsonResponse(200, storedMap);
    renameFirstNode(canvas, 'Beta blocker 2');

    await waitFor(() => expect(patchedNodeCounts).toEqual([3, 3]), {
      timeout: 3000,
    });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
