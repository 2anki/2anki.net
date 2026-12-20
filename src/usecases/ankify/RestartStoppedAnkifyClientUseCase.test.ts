import { vi, type Mock } from 'vitest';

import {
  CLIENT_RESTART_COOLDOWN_MS,
  RestartLock,
  RestartStoppedAnkifyClientUseCase,
} from './RestartStoppedAnkifyClientUseCase';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifyNotionSubscriptionsRepositoryInterface } from '../../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import { AnkifyClient, AnkifyNotionSubscription } from '../../entities/ankify';
import {
  ADVISORY_LOCK_NAMESPACES,
  ExclusiveRun,
} from '../../data_layer/JobLockRepository';
import {
  ANKI_CLIENT_RESTARTING_MESSAGE,
  ANKI_CLIENT_RESTART_FAILED_MESSAGE,
} from '../../lib/ankify/offlineBackoff';
import {
  AnkifyClientChangedError,
  ContainerRestart,
  DockerUnavailableError,
} from '../../services/ankify/RacService';

const OWNER = 42;
const AUTO_SYNC_PRODUCT = 'prod_auto_sync';

const client = (): AnkifyClient => ({
  id: 5,
  owner: OWNER,
  container_id: 'container-old',
  container_name: 'old',
  anki_port: 20007,
  vnc_port: 0,
  novnc_port: 22007,
  anki_connect_api_key: 'key',
  status: 'active',
  created_at: new Date('2026-12-01T00:00:00Z'),
  last_active_at: new Date('2026-12-01T00:00:00Z'),
});

const subscription = (
  overrides: Partial<AnkifyNotionSubscription> = {}
): AnkifyNotionSubscription => ({
  id: 7,
  owner: OWNER,
  ankify_client_id: 5,
  notion_page_id: 'page',
  notion_page_title: null,
  notion_page_url: null,
  notion_page_icon: null,
  target_deck: null,
  enabled: true,
  last_polled_at: null,
  last_synced_at: null,
  last_error: null,
  created_at: new Date('2026-12-01T00:00:00Z'),
  updated_at: new Date('2026-12-01T00:00:00Z'),
  ...overrides,
});

interface Setup {
  user?: { patreon: boolean | null; ankify_access?: boolean; email: string };
  activeSubscriptions?: { active: boolean; stripe_product_id: string }[];
  subscriptionRow?: AnkifyNotionSubscription | null;
  clientRow?: AnkifyClient | null;
  restart?: () => Promise<ContainerRestart>;
  lockHeld?: boolean;
}

const build = (setup: Setup = {}) => {
  let now = new Date('2026-12-20T10:00:00Z').getTime();
  const clients = {
    findActiveByOwner: vi.fn(async () =>
      setup.clientRow === undefined ? client() : setup.clientRow
    ),
  } as unknown as AnkifyClientsRepositoryInterface;
  const recordPoll = vi.fn(async () => undefined);
  const subscriptions = {
    findById: vi.fn(async () =>
      setup.subscriptionRow === undefined
        ? subscription()
        : setup.subscriptionRow
    ),
    recordPoll,
  } as unknown as AnkifyNotionSubscriptionsRepositoryInterface;
  const users = {
    getById: vi.fn(async () =>
      setup.user === undefined
        ? { patreon: true, ankify_access: false, email: 'owner@example.com' }
        : setup.user
    ),
  };
  const activeSubscriptionsFor = vi.fn(
    async () => setup.activeSubscriptions ?? []
  );
  const restartStoppedContainer: Mock<
    (c: AnkifyClient) => Promise<ContainerRestart>
  > = vi.fn(setup.restart ?? (async () => 'restarted' as const));
  const lockAttempts = vi.fn();
  const lock: RestartLock = {
    runExclusivelyForId: async <T>(
      namespace: number,
      id: number,
      fn: () => Promise<T>
    ): Promise<ExclusiveRun<T>> => {
      lockAttempts(namespace, id);
      return setup.lockHeld
        ? { acquired: false, reason: 'held' }
        : { acquired: true, value: await fn() };
    },
  };
  const useCase = new RestartStoppedAnkifyClientUseCase(
    clients,
    subscriptions,
    users,
    activeSubscriptionsFor,
    { restartStoppedContainer },
    lock,
    AUTO_SYNC_PRODUCT,
    () => now
  );
  return {
    useCase,
    recordPoll,
    restartStoppedContainer,
    lockAttempts,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

describe('RestartStoppedAnkifyClientUseCase', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('restarts the stopped client of an owner with access and tells the user', async () => {
    const { useCase, restartStoppedContainer, recordPoll, lockAttempts } =
      build();

    const outcome = await useCase.execute(OWNER, 7);

    expect(outcome).toBe('restarted');
    expect(lockAttempts).toHaveBeenCalledWith(
      ADVISORY_LOCK_NAMESPACES.ankifyClientRestart,
      0
    );
    expect(restartStoppedContainer).toHaveBeenCalledWith(client());
    expect(recordPoll).toHaveBeenCalledWith(7, {
      error: ANKI_CLIENT_RESTARTING_MESSAGE,
    });
  });

  test('restarts for an owner whose access comes from an Auto Sync subscription', async () => {
    const { useCase, restartStoppedContainer } = build({
      user: {
        patreon: false,
        ankify_access: false,
        email: 'payer@example.com',
      },
      activeSubscriptions: [
        { active: true, stripe_product_id: AUTO_SYNC_PRODUCT },
      ],
    });

    expect(await useCase.execute(OWNER, 7)).toBe('restarted');
    expect(restartStoppedContainer).toHaveBeenCalledTimes(1);
  });

  test('restarts once for several subscriptions of one owner in the same tick', async () => {
    const { useCase, restartStoppedContainer } = build();

    await useCase.execute(OWNER, 7);
    const second = await useCase.execute(OWNER, 8);

    expect(second).toBe('cooling_down');
    expect(restartStoppedContainer).toHaveBeenCalledTimes(1);
  });

  test('never restarts for an owner whose access lapsed', async () => {
    const { useCase, restartStoppedContainer, recordPoll } = build({
      user: { patreon: false, ankify_access: false, email: 'gone@example.com' },
      activeSubscriptions: [{ active: true, stripe_product_id: 'prod_other' }],
    });

    expect(await useCase.execute(OWNER, 7)).toBe('not_eligible');
    expect(restartStoppedContainer).not.toHaveBeenCalled();
    expect(recordPoll).not.toHaveBeenCalled();
  });

  test('never restarts for a disabled subscription', async () => {
    const { useCase, restartStoppedContainer } = build({
      subscriptionRow: subscription({ enabled: false }),
    });

    expect(await useCase.execute(OWNER, 7)).toBe('not_eligible');
    expect(restartStoppedContainer).not.toHaveBeenCalled();
  });

  test('never provisions a new client when the owner has no client row', async () => {
    const { useCase, restartStoppedContainer } = build({ clientRow: null });

    expect(await useCase.execute(OWNER, 7)).toBe('no_client');
    expect(restartStoppedContainer).not.toHaveBeenCalled();
  });

  test('leaves the message alone and checks again next tick when the container still runs', async () => {
    const { useCase, restartStoppedContainer, recordPoll } = build({
      restart: async () => 'running',
    });

    expect(await useCase.execute(OWNER, 7)).toBe('running');
    expect(await useCase.execute(OWNER, 7)).toBe('running');
    expect(restartStoppedContainer).toHaveBeenCalledTimes(2);
    expect(recordPoll).not.toHaveBeenCalled();
  });

  test('skips without counting an attempt when another restart holds the lock', async () => {
    const { useCase, restartStoppedContainer, lockAttempts } = build({
      lockHeld: true,
    });

    expect(await useCase.execute(OWNER, 7)).toBe('busy');
    expect(await useCase.execute(OWNER, 7)).toBe('busy');
    expect(lockAttempts).toHaveBeenCalledTimes(2);
    expect(restartStoppedContainer).not.toHaveBeenCalled();
  });

  test('a failed restart logs once, says so honestly and waits an hour before the next try', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { useCase, restartStoppedContainer, recordPoll, advance } = build({
      restart: async () => {
        throw new Error('image missing');
      },
    });

    expect(await useCase.execute(OWNER, 7)).toBe('restart_failed');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(recordPoll).toHaveBeenLastCalledWith(7, {
      error: ANKI_CLIENT_RESTART_FAILED_MESSAGE,
    });

    advance(CLIENT_RESTART_COOLDOWN_MS - 1);
    expect(await useCase.execute(OWNER, 8)).toBe('cooling_down');
    expect(recordPoll).toHaveBeenLastCalledWith(8, {
      error: ANKI_CLIENT_RESTART_FAILED_MESSAGE,
    });
    expect(restartStoppedContainer).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);

    advance(1);
    expect(await useCase.execute(OWNER, 7)).toBe('restart_failed');
    expect(restartStoppedContainer).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  test('Docker unreachable leaves last_error alone and retries next tick', async () => {
    const { useCase, restartStoppedContainer, recordPoll } = build({
      restart: async () => {
        throw new DockerUnavailableError(new Error('socket hang up'));
      },
    });

    expect(await useCase.execute(OWNER, 7)).toBe('docker_unavailable');
    expect(await useCase.execute(OWNER, 7)).toBe('docker_unavailable');
    expect(restartStoppedContainer).toHaveBeenCalledTimes(2);
    expect(recordPoll).not.toHaveBeenCalled();
  });

  test('a client row that changed meanwhile leaves last_error alone and retries next tick', async () => {
    const { useCase, restartStoppedContainer, recordPoll } = build({
      restart: async () => {
        throw new AnkifyClientChangedError(5);
      },
    });

    expect(await useCase.execute(OWNER, 7)).toBe('client_changed');
    expect(await useCase.execute(OWNER, 7)).toBe('client_changed');
    expect(restartStoppedContainer).toHaveBeenCalledTimes(2);
    expect(recordPoll).not.toHaveBeenCalled();
  });

  test('keeps the restarting message through the cooldown so a still-booting Anki stays exempt from the lapse backoff', async () => {
    const { useCase, restartStoppedContainer, recordPoll, advance } = build();

    expect(await useCase.execute(OWNER, 7)).toBe('restarted');
    advance(5 * 60 * 1000);
    expect(await useCase.execute(OWNER, 7)).toBe('cooling_down');

    expect(recordPoll).toHaveBeenCalledTimes(2);
    expect(recordPoll).toHaveBeenLastCalledWith(7, {
      error: ANKI_CLIENT_RESTARTING_MESSAGE,
    });
    expect(restartStoppedContainer).toHaveBeenCalledTimes(1);
  });

  test('a stopped client in the cooldown hour does not claim a restart', async () => {
    const setup: Setup = {};
    const { useCase, recordPoll, advance } = build(setup);

    expect(await useCase.execute(OWNER, 7)).toBe('restarted');
    setup.clientRow = null;
    advance(5 * 60 * 1000);
    expect(await useCase.execute(OWNER, 7)).toBe('cooling_down');

    expect(recordPoll).toHaveBeenCalledTimes(1);
  });
});
