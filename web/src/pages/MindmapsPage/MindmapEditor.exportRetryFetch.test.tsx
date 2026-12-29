import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { createElement, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({ children }: { children?: ReactNode }) =>
    createElement('div', { 'data-testid': 'react-flow' }, children),
  Controls: () => null,
  Background: () => null,
  useNodesState: (initial: unknown[]) => {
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

const EXPORT_FAILED =
  "Couldn't export this deck. Try again, or email support@2anki.net.";

const storedMap = {
  id: 'map-1',
  user_id: 42,
  title: 'Pharmacology',
  data: { nodes: [], edges: [] },
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};

const access = {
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

function deckResponse(): Response {
  return new Response('deck', {
    status: 200,
    headers: { 'X-Saved-To-My-Decks': '1' },
  });
}

let exportReplies: (() => Promise<Response>)[] = [];
let exportCalls = 0;

function fakeServer(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  const method = init?.method ?? 'GET';
  if (method === 'POST' && url === '/api/mindmaps/map-1/export') {
    const reply = exportReplies[exportCalls];
    exportCalls += 1;
    return reply();
  }
  if (url === '/api/mindmaps/map-1') {
    return Promise.resolve(jsonResponse(200, storedMap));
  }
  if (url === '/api/mindmaps') {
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

function setInnerWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
}

async function renderEditor() {
  const { MindmapEditor } = await import('./MindmapEditor');
  render(createElement(MindmapEditor), { wrapper });
}

async function openExportDialog() {
  const bar = await screen.findByTestId('editor-mobile-bar');
  fireEvent.click(within(bar).getByRole('button', { name: /download deck/i }));
  return screen.findByRole('dialog');
}

function clickDownload(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('button', { name: /download/i }));
}

describe('MindmapEditor export retry against the export endpoint', () => {
  const originalInnerWidth = window.innerWidth;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    exportReplies = [];
    exportCalls = 0;
    vi.stubGlobal('fetch', vi.fn(fakeServer));
    URL.createObjectURL = vi.fn().mockReturnValue('blob:deck');
    URL.revokeObjectURL = vi.fn();
    setInnerWidth(375);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    setInnerWidth(originalInnerWidth);
  });

  it('clears the failure alert when the next Download click succeeds', async () => {
    let finishRetry: (response: Response) => void = () => {};
    exportReplies = [
      () => Promise.resolve(jsonResponse(500, { message: 'Internal error' })),
      () =>
        new Promise<Response>((resolve) => {
          finishRetry = resolve;
        }),
    ];
    await renderEditor();
    const dialog = await openExportDialog();
    clickDownload(dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      EXPORT_FAILED
    );

    clickDownload(dialog);

    expect(within(dialog).queryByRole('alert')).toBeNull();
    await waitFor(() => expect(exportCalls).toBe(2));
    finishRetry(deckResponse());
    expect(
      await screen.findByText('Deck downloaded and saved to My decks.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(exportCalls).toBe(2);
  });

  it('shows no failure alert after the dialog is closed and reopened', async () => {
    exportReplies = [
      () => Promise.resolve(jsonResponse(500, { message: 'Internal error' })),
    ];
    await renderEditor();
    const dialog = await openExportDialog();
    clickDownload(dialog);
    await within(dialog).findByRole('alert');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const reopened = await openExportDialog();

    expect(within(reopened).queryByRole('alert')).toBeNull();
    expect(
      within(reopened).getByRole('button', { name: /download/i })
    ).toBeEnabled();
    expect(exportCalls).toBe(1);
  });

  it('shows no failure alert when a download cancelled mid-flight later fails', async () => {
    let finishExport: (response: Response) => void = () => {};
    exportReplies = [
      () =>
        new Promise<Response>((resolve) => {
          finishExport = resolve;
        }),
    ];
    await renderEditor();
    const dialog = await openExportDialog();
    clickDownload(dialog);
    await waitFor(() => expect(exportCalls).toBe(1));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      finishExport(jsonResponse(500, { message: 'Internal error' }));
    });
    const reopened = await openExportDialog();

    expect(within(reopened).queryByRole('alert')).toBeNull();
    expect(screen.queryByText(EXPORT_FAILED)).toBeNull();
    expect(exportCalls).toBe(1);
  });
});
