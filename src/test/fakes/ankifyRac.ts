import { vi, type Mocked } from 'vitest';

import type { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import type { AnkifySessionTokensRepositoryInterface } from '../../data_layer/ankify/AnkifySessionTokensRepository';
import type {
  AnkifyClient,
  AnkifySessionToken,
  NewAnkifyClient,
  NewAnkifySessionToken,
} from '../../entities/ankify';
import type {
  DockerContainerLike,
  DockerLike,
} from '../../services/ankify/RacService';

export const makeRepo = (
  overrides: Partial<AnkifyClientsRepositoryInterface> = {}
): Mocked<AnkifyClientsRepositoryInterface> =>
  ({
    create: vi.fn(async (input: NewAnkifyClient): Promise<AnkifyClient> => ({
      id: 1,
      status: 'active',
      created_at: new Date(),
      last_active_at: new Date(),
      ...input,
    })),
    listByOwner: vi.fn(async () => []),
    findActiveById: vi.fn(async () => null),
    findActiveByOwner: vi.fn(async () => null),
    setStatus: vi.fn(async () => undefined),
    deleteByIdAndContainer: vi.fn(async () => 1),
    touchLastActiveAt: vi.fn(async () => undefined),
    reservedPorts: vi.fn(async () => []),
    listIdleSince: vi.fn(async () => []),
    replaceContainer: vi.fn(async () => 1),
    ...overrides,
  }) as Mocked<AnkifyClientsRepositoryInterface>;

interface TokenStore {
  rows: AnkifySessionToken[];
  nextId: number;
}

export const makeTokens = (
  overrides: Partial<AnkifySessionTokensRepositoryInterface> = {}
): Mocked<AnkifySessionTokensRepositoryInterface> & {
  store: TokenStore;
} => {
  const store: TokenStore = { rows: [], nextId: 1 };
  const insertForSession = vi.fn(
    async (
      input: NewAnkifySessionToken,
      _sessionToken: string
    ): Promise<AnkifySessionToken | null> => {
      const row: AnkifySessionToken = {
        id: store.nextId++,
        ankify_client_id: input.ankify_client_id,
        owner: input.owner,
        token_hash: input.token_hash,
        expires_at: input.expires_at,
        last_used_at: null,
        revoked_at: null,
        created_at: new Date(),
      };
      store.rows.push(row);
      return row;
    }
  );
  const findActiveByHash = vi.fn(
    async (tokenHash: string) =>
      store.rows.find(
        (row) =>
          row.token_hash === tokenHash &&
          row.revoked_at == null &&
          row.expires_at.getTime() > Date.now()
      ) ?? null
  );
  const findActiveByClientId = vi.fn(
    async (ankifyClientId: number) =>
      store.rows.find(
        (row) =>
          row.ankify_client_id === ankifyClientId &&
          row.revoked_at == null &&
          row.expires_at.getTime() > Date.now()
      ) ?? null
  );
  const touchLastUsed = vi.fn(async (id: number) => {
    const row = store.rows.find((r) => r.id === id);
    if (row != null) row.last_used_at = new Date();
  });
  const revokeByClientId = vi.fn(async (ankifyClientId: number) => {
    for (const row of store.rows) {
      if (row.ankify_client_id === ankifyClientId && row.revoked_at == null) {
        row.revoked_at = new Date();
      }
    }
  });
  return Object.assign(
    {
      insertForSession,
      findActiveByHash,
      findActiveByClientId,
      touchLastUsed,
      revokeByClientId,
      ...overrides,
    } as Mocked<AnkifySessionTokensRepositoryInterface>,
    { store }
  );
};

export const makeContainer = (
  id: string,
  name = '/test-container'
): DockerContainerLike =>
  ({
    id,
    start: vi.fn(async () => undefined),
    inspect: vi.fn(async () => ({ Name: name })),
    stop: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  }) as unknown as DockerContainerLike;

export const makeDocker = (
  overrides: Partial<DockerLike> = {},
  createdContainer: DockerContainerLike = makeContainer('container-abc')
): Mocked<DockerLike> =>
  ({
    listContainers: vi.fn(async () => []),
    createContainer: vi.fn(async () => createdContainer),
    getContainer: vi.fn(() => createdContainer),
    ...overrides,
  }) as Mocked<DockerLike>;
