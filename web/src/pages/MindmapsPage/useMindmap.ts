import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { get, post, patch, del } from '../../lib/backend/api';
import {
  BAD_REQUEST,
  PAYMENT_REQUIRED,
  UNAUTHORIZED,
} from '../../lib/backend/http';

export interface MindmapImageMeta {
  url: string;
  width: number;
  height: number;
}

export interface MindmapNode {
  id: string;
  label: string;
  position?: { x: number; y: number };
  width?: number;
  height?: number;
  color?: string | null;
  image?: MindmapImageMeta;
}

export interface MindmapEdge {
  source: string;
  target: string;
}

export interface MindmapData {
  nodes: MindmapNode[];
  edges: MindmapEdge[];
}

export interface Mindmap {
  id: string;
  user_id: number;
  title: string;
  data: MindmapData;
  created_at: string;
  updated_at: string;
}

export interface MindmapAccessInfo {
  hasUnlimited: boolean;
  currentCount: number;
  freeMapLimit: number;
  maxNodesPerMap: number;
  canUpgrade: boolean;
}

export interface ListMindmapsResult {
  maps: Mindmap[];
  access: MindmapAccessInfo;
}

const QUERY_KEY = 'mindmaps';

export function useMindmapList() {
  return useQuery<ListMindmapsResult>({
    queryKey: [QUERY_KEY],
    queryFn: () => get('/api/mindmaps'),
  });
}

export function useMindmapById(id: string | null) {
  return useQuery<Mindmap>({
    queryKey: [QUERY_KEY, id],
    queryFn: () => get(`/api/mindmaps/${id}`),
    enabled: id != null,
  });
}

export class MindmapSessionExpiredError extends Error {
  constructor() {
    super('The session has expired');
    this.name = 'MindmapSessionExpiredError';
  }
}

export class MindmapMapLimitError extends Error {
  constructor(readonly limit: number | null) {
    super('The account is at its mind map limit');
    this.name = 'MindmapMapLimitError';
  }
}

export function useCreateMindmap() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (title: string): Promise<Mindmap> => {
      const response = await post('/api/mindmaps', { title });
      if (response.status === UNAUTHORIZED) {
        throw new MindmapSessionExpiredError();
      }
      if (response.status === PAYMENT_REQUIRED) {
        throw new MindmapMapLimitError(await readRefusedLimit(response));
      }
      if (!response.ok) {
        throw new Error(`Creating the mind map failed (${response.status})`);
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
    },
    onError: (error) => {
      if (error instanceof MindmapMapLimitError) {
        queryClient.invalidateQueries({ queryKey: [QUERY_KEY], exact: true });
      }
    },
  });
}

export class MindmapNodeLimitError extends Error {
  constructor(readonly limit: number | null) {
    super('Mind map is over its node limit');
    this.name = 'MindmapNodeLimitError';
  }
}

export class MindmapTooManyLinksError extends Error {
  constructor() {
    super('Mind map has too many links');
    this.name = 'MindmapTooManyLinksError';
  }
}

async function isRefusedForLinks(response: Response): Promise<boolean> {
  try {
    const body: unknown = await response.json();
    return (
      typeof body === 'object' &&
      body != null &&
      'code' in body &&
      body.code === 'mindmap_too_many_links'
    );
  } catch {
    return false;
  }
}

async function readRefusedLimit(response: Response): Promise<number | null> {
  try {
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body == null || !('limit' in body)) {
      return null;
    }
    return typeof body.limit === 'number' ? body.limit : null;
  } catch {
    return null;
  }
}

export function useUpdateMindmap(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (updates: { title?: string; data?: MindmapData }) => {
      const response = await patch(`/api/mindmaps/${id}`, updates);
      if (response.status === UNAUTHORIZED) {
        throw new MindmapSessionExpiredError();
      }
      if (response.status === PAYMENT_REQUIRED) {
        throw new MindmapNodeLimitError(await readRefusedLimit(response));
      }
      if (
        response.status === BAD_REQUEST &&
        (await isRefusedForLinks(response))
      ) {
        throw new MindmapTooManyLinksError();
      }
      if (!response.ok) {
        throw new Error(`Saving the mind map failed (${response.status})`);
      }
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QUERY_KEY, id] });
      queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
    },
    onError: (error) => {
      if (error instanceof MindmapNodeLimitError) {
        queryClient.invalidateQueries({ queryKey: [QUERY_KEY], exact: true });
      }
    },
  });
}

export function useDeleteMindmap() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const response = await del(`/api/mindmaps/${id}`);
      if (response?.ok !== true) {
        throw new Error(
          `Deleting the mind map failed (${response?.status ?? 'redirected'})`
        );
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
    },
  });
}

export type MindmapCardType = 'basic' | 'cloze' | 'markmap';

export async function uploadMindmapImage(
  mapId: string,
  file: File
): Promise<MindmapImageMeta> {
  const form = new FormData();
  form.append('image', file);
  const response = await fetch(`/api/mindmaps/${mapId}/images`, {
    method: 'POST',
    credentials: 'include',
    body: form,
  });
  if (!response.ok) {
    throw new Error(`Image upload failed: ${response.statusText}`);
  }
  return response.json();
}

export interface MindmapExportResult {
  blob: Blob;
  excludedNodeCount: number;
  savedToMyDecks: boolean;
}

function parseExcludedNodeCount(headers: Headers): number {
  const raw = headers.get('X-Excluded-Node-Count');
  if (raw == null) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export class MindmapExportRefusedError extends Error {
  constructor() {
    super('A node in the mind map cannot be read');
    this.name = 'MindmapExportRefusedError';
  }
}

async function isUnreadableNodeRefusal(response: Response): Promise<boolean> {
  try {
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body == null || !('code' in body)) {
      return false;
    }
    return body.code === 'nested_too_deeply' || body.code === 'too_large';
  } catch {
    return false;
  }
}

export async function exportMindmap(
  id: string,
  deckName: string,
  cardType: MindmapCardType = 'cloze'
): Promise<MindmapExportResult> {
  const response = await fetch(`/api/mindmaps/${id}/export`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deck_name: deckName, card_type: cardType }),
  });
  if (!response.ok) {
    if (await isUnreadableNodeRefusal(response)) {
      throw new MindmapExportRefusedError();
    }
    throw new Error(`Export failed: ${response.statusText}`);
  }
  return {
    blob: await response.blob(),
    excludedNodeCount: parseExcludedNodeCount(response.headers),
    savedToMyDecks: response.headers.get('X-Saved-To-My-Decks') === '1',
  };
}
