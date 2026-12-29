import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mockSetNodes = vi.fn();
const mockSetEdges = vi.fn();

const {
  mockExportMindmap,
  mockUploadMindmapImage,
  mockUseMindmapById,
  mockUseUpdateMindmap,
} = vi.hoisted(() => ({
  mockExportMindmap: vi.fn(),
  mockUploadMindmapImage: vi.fn(),
  mockUseMindmapById: vi.fn(),
  mockUseUpdateMindmap: vi.fn(),
}));

vi.mock('./useMindmap', async (importActual) => ({
  MindmapExportRefusedError: (
    await importActual<typeof import('./useMindmap')>()
  ).MindmapExportRefusedError,
  useMindmapById: mockUseMindmapById,
  useMindmapList: () => ({ data: undefined }),
  useUpdateMindmap: mockUseUpdateMindmap,
  exportMindmap: mockExportMindmap,
  uploadMindmapImage: mockUploadMindmapImage,
}));

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({
    children,
    forceColorMode,
    'data-hj-suppress': hjSuppress,
  }: {
    children?: ReactNode;
    forceColorMode?: string;
    'data-hj-suppress'?: boolean;
  }) =>
    createElement(
      'div',
      {
        'data-testid': 'react-flow',
        'data-force-color-mode': forceColorMode,
        'data-hj-suppress': hjSuppress,
      },
      children
    ),
  Controls: () => null,
  Background: () => null,
  useNodesState: () => [[], mockSetNodes, vi.fn()],
  useEdgesState: () => [[], mockSetEdges, vi.fn()],
  addEdge: vi.fn(),
  ConnectionMode: { Loose: 'loose' },
}));

function MockGraph() {
  return {
    setDefaultEdgeLabel: vi.fn(),
    setGraph: vi.fn(),
    setNode: vi.fn(),
    setEdge: vi.fn(),
    node: vi.fn().mockReturnValue({ x: 0, y: 0 }),
  };
}

vi.mock('dagre', () => ({
  default: {
    graphlib: { Graph: MockGraph },
    layout: vi.fn(),
  },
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

const baseMap = {
  id: 'map-1',
  user_id: 42,
  title: 'Test map',
  data: { nodes: [], edges: [] },
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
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

function setInnerWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  });
}

const EXPORT_FAILED =
  "Couldn't export this deck. Try again, or email support@2anki.net.";

async function openExportDialog() {
  const bar = await screen.findByTestId('editor-mobile-bar');
  fireEvent.click(within(bar).getByRole('button', { name: /download deck/i }));
  return screen.findByRole('dialog');
}

function clickDownload(dialog: HTMLElement) {
  fireEvent.click(within(dialog).getByRole('button', { name: /download/i }));
}

describe('MindmapEditor export dialog after a failed export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseMindmapById.mockReturnValue({ data: baseMap, isLoading: false });
    mockUseUpdateMindmap.mockReturnValue({ mutate: vi.fn() });
    URL.createObjectURL = vi.fn().mockReturnValue('blob:deck');
    URL.revokeObjectURL = vi.fn();
    setInnerWidth(375);
  });

  it('clears the failure alert when the next Download click succeeds', async () => {
    let finishRetry: (value: unknown) => void = () => {};
    mockExportMindmap
      .mockRejectedValueOnce(new Error('Export failed'))
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishRetry = resolve;
        })
      );
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    const dialog = await openExportDialog();
    clickDownload(dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      EXPORT_FAILED
    );

    clickDownload(dialog);

    expect(within(dialog).queryByRole('alert')).toBeNull();
    finishRetry({
      blob: new Blob(['deck']),
      excludedNodeCount: 0,
      savedToMyDecks: true,
    });
    expect(
      await screen.findByText('Deck downloaded and saved to My decks.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockExportMindmap).toHaveBeenCalledTimes(2);
  });

  it('shows no failure alert after the dialog is closed and reopened', async () => {
    mockExportMindmap.mockRejectedValueOnce(new Error('Export failed'));
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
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
  });
});
