import { vi, type Mocked } from 'vitest';

import {
  RestartLock,
  RestartStoppedAnkifyClientUseCase,
} from './RestartStoppedAnkifyClientUseCase';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifyNotionSubscriptionsRepositoryInterface } from '../../data_layer/ankify/AnkifyNotionSubscriptionsRepository';
import { ExclusiveRun } from '../../data_layer/JobLockRepository';
import { AnkifyClient } from '../../entities/ankify';
import {
  DockerContainerLike,
  DockerLike,
  RacService,
} from '../../services/ankify/RacService';
import {
  makeContainer,
  makeDocker,
  makeRepo,
  makeTokens,
} from '../../test/fakes/ankifyRac';

const OWNER = 42;

const deadClient = (): AnkifyClient => ({
  id: 5,
  owner: OWNER,
  container_id: 'container-old',
  container_name: 'old',
  anki_port: 20007,
  vnc_port: 0,
  novnc_port: 22007,
  anki_connect_api_key: 'old-key',
  status: 'active',
  created_at: new Date('2026-12-01T00:00:00Z'),
  last_active_at: new Date('2026-12-01T00:00:00Z'),
});

const oldContainerFailingInspectWith = (
  statusCode: number
): DockerContainerLike =>
  Object.assign(makeContainer('container-old'), {
    inspect: vi.fn(async () => {
      throw Object.assign(new Error('docker said no'), { statusCode });
    }),
  });

const dockerWith = (
  old: DockerContainerLike,
  fresh: DockerContainerLike
): Mocked<DockerLike> =>
  makeDocker(
    {
      getContainer: vi.fn((id: string) =>
        id === old.id ? old : fresh
      ) as Mocked<DockerLike>['getContainer'],
    },
    fresh
  );

const freeLock: RestartLock = {
  runExclusivelyForId: async <T>(
    _namespace: number,
    _id: number,
    fn: () => Promise<T>
  ): Promise<ExclusiveRun<T>> => ({ acquired: true, value: await fn() }),
};

const build = (
  docker: Mocked<DockerLike>,
  clients: Mocked<AnkifyClientsRepositoryInterface>
) => {
  const recordPoll = vi.fn(async () => undefined);
  const subscriptions = {
    findById: vi.fn(async () => ({ id: 7, owner: OWNER, enabled: true })),
    recordPoll,
  } as unknown as AnkifyNotionSubscriptionsRepositoryInterface;
  const rac = new RacService(clients, docker, makeTokens());
  const useCase = new RestartStoppedAnkifyClientUseCase(
    clients,
    subscriptions,
    {
      getById: async () => ({
        patreon: true,
        ankify_access: false,
        email: 'owner@example.com',
      }),
    },
    async () => [],
    rac,
    freeLock,
    'prod_auto_sync',
    () => new Date('2026-12-20T10:00:00Z').getTime()
  );
  return { useCase, recordPoll };
};

describe('RestartStoppedAnkifyClientUseCase with the real RacService', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('a Docker inspect 500 reports docker_unavailable and writes no last_error', async () => {
    const fresh = makeContainer('container-new', '/fresh');
    const docker = dockerWith(oldContainerFailingInspectWith(500), fresh);
    const clients = makeRepo({
      findActiveByOwner: vi.fn(async () => deadClient()),
    });
    const { useCase, recordPoll } = build(docker, clients);

    const outcome = await useCase.execute(OWNER, 7);

    expect(outcome).toBe('docker_unavailable');
    expect(docker.createContainer).not.toHaveBeenCalled();
    expect(clients.replaceContainer).not.toHaveBeenCalled();
    expect(recordPoll).not.toHaveBeenCalled();
  });

  test('a row another path changed reports client_changed, removes the new container and writes no last_error', async () => {
    const fresh = makeContainer('container-new', '/fresh');
    const docker = dockerWith(oldContainerFailingInspectWith(404), fresh);
    const clients = makeRepo({
      findActiveByOwner: vi.fn(async () => deadClient()),
      replaceContainer: vi.fn(async () => 0),
    });
    const { useCase, recordPoll } = build(docker, clients);

    const outcome = await useCase.execute(OWNER, 7);

    expect(outcome).toBe('client_changed');
    expect(clients.replaceContainer).toHaveBeenCalledWith(
      5,
      'container-old',
      expect.objectContaining({ container_id: 'container-new' })
    );
    expect(fresh.remove).toHaveBeenCalledWith({ force: true });
    expect(clients.deleteByIdAndContainer).not.toHaveBeenCalled();
    expect(recordPoll).not.toHaveBeenCalled();
  });
});
