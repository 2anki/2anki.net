import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../../lib/i18n';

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

describe('MindmapEditor key names', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseMindmapById.mockReturnValue({ data: baseMap, isLoading: false });
    mockUseUpdateMindmap.mockReturnValue({ mutate: vi.fn() });
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['de', 'Rücktaste'],
    ['fr', 'Retour arrière'],
    ['es', 'Retroceso'],
    ['ja', 'BackSpace'],
  ])(
    'prints the %s name for the delete key in the shortcut list',
    async (language, keyName) => {
      await i18n.changeLanguage(language);
      const { MindmapEditor } = await import('./MindmapEditor');
      render(createElement(MindmapEditor), { wrapper });
      expect(screen.getByText(keyName, { selector: 'kbd' })).toBeDefined();
      expect(screen.queryByText('Backspace', { selector: 'kbd' })).toBeNull();
    }
  );

  it.each(['en', 'zh'])(
    'keeps the printed Backspace label in %s',
    async (language) => {
      await i18n.changeLanguage(language);
      const { MindmapEditor } = await import('./MindmapEditor');
      render(createElement(MindmapEditor), { wrapper });
      expect(screen.getByText('Backspace', { selector: 'kbd' })).toBeDefined();
    }
  );

  it('joins translated key names in combined shortcuts', async () => {
    await i18n.changeLanguage('de');
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MindmapEditor), { wrapper });
    expect(
      screen.getByText('Umschalt+Eingabe', { selector: 'kbd' })
    ).toBeDefined();
    expect(screen.getByText('Strg/Cmd+A', { selector: 'kbd' })).toBeDefined();
  });
});
