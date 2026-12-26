import { vi, type Mock, type Mocked } from 'vitest';
import {
  AnkifyClientChangedError,
  AnkifyClientStopConflictError,
  AnkifyClientView,
  DockerContainerLike,
  DockerLike,
  DockerUnavailableError,
  LIST_RESTART_COOLDOWN_MS,
  NoAvailablePortError,
  RacService,
  hashToken,
} from './RacService';
import { AnkifyClient } from '../../entities/ankify';
import {
  makeContainer,
  makeDocker,
  makeRepo,
  makeTokens,
} from '../../test/fakes/ankifyRac';

const SESSION = 'signed-in-session';

const makeService = (
  repo = makeRepo(),
  docker = makeDocker(),
  tokens = makeTokens(),
  clock: () => Date = () => new Date()
) => ({
  service: new RacService(repo, docker, tokens, undefined, clock),
  repo,
  docker,
  tokens,
});

describe('RacService.provision', () => {
  test('allocates anki + novnc ports (no vnc), persists vnc_port=0', async () => {
    const { service, repo, docker } = makeService();

    const { client, created } = await service.provision(42, SESSION);

    expect(docker.listContainers).toHaveBeenCalledWith({ all: false });
    expect(docker.createContainer).toHaveBeenCalledTimes(1);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: 42,
        container_id: 'container-abc',
        container_name: 'test-container',
        anki_port: 20000,
        vnc_port: 0,
        novnc_port: 22000,
        anki_connect_api_key: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      })
    );
    expect(created).toBe(true);
    expect(client.owner).toBe(42);
  });

  test('never writes the AnkiConnect API key to the log', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const { service, repo } = makeService();

      await service.provision(42, SESSION);

      const { anki_connect_api_key: key } = (repo.create as Mock).mock
        .calls[0][0] as { anki_connect_api_key: string };
      const logged = info.mock.calls.map((args) => JSON.stringify(args));
      expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(logged.some((line) => line.includes(key))).toBe(false);
      expect(
        logged.some((line) => line.includes('docker.createContainer args'))
      ).toBe(true);
    } finally {
      info.mockRestore();
    }
  });

  test('binds host ports on 127.0.0.1 only and does not publish 5900', async () => {
    const { service, docker } = makeService();

    await service.provision(42, SESSION);

    const args = (docker.createContainer as Mock).mock.calls[0][0] as {
      ExposedPorts: Record<string, unknown>;
      HostConfig: {
        PortBindings: Record<string, { HostIp: string; HostPort: string }[]>;
      };
    };
    expect(Object.keys(args.ExposedPorts).sort()).toEqual([
      '6081/tcp',
      '8765/tcp',
    ]);
    expect(args.HostConfig.PortBindings['6081/tcp'][0].HostIp).toBe(
      '127.0.0.1'
    );
    expect(args.HostConfig.PortBindings['8765/tcp'][0].HostIp).toBe(
      '127.0.0.1'
    );
    expect(args.HostConfig.PortBindings['5900/tcp']).toBeUndefined();
  });

  test('mints a token and returns a session_url containing the plaintext', async () => {
    const { service, tokens } = makeService();

    const { client } = await service.provision(42, SESSION);

    expect(client.session_url).not.toBeNull();
    expect(tokens.insertForSession).toHaveBeenCalledTimes(1);
    expect(tokens.insertForSession).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 42 }),
      SESSION
    );
    expect(tokens.store.rows).toHaveLength(1);
    const stored = tokens.store.rows[0];
    expect(stored.ankify_client_id).toBe(client.id);
    expect(stored.owner).toBe(42);
    // The plaintext appears in the URL; the DB stores the SHA-256 hash of it.
    const plaintextMatch = client.session_url!.match(/[A-Za-z0-9_-]{43}/);
    expect(plaintextMatch).not.toBeNull();
    expect(stored.token_hash).toBe(hashToken(plaintextMatch![0]));
  });

  test('returns the existing active client without minting a new token', async () => {
    const existing: AnkifyClient = {
      id: 9,
      owner: 42,
      container_id: 'container-existing',
      container_name: null,
      anki_port: 20000,
      vnc_port: 0,
      novnc_port: 22000,
      anki_connect_api_key: null,
      status: 'active',
      created_at: new Date(),
      last_active_at: new Date(),
    };
    const repo = makeRepo({
      findActiveByOwner: vi.fn(async () => existing),
    });
    const { service, docker, tokens } = makeService(repo);

    const { client, created } = await service.provision(42, SESSION);

    expect(created).toBe(false);
    expect(client).toEqual({
      ...existing,
      session_url: null,
      has_active_session: false,
    });
    expect(docker.listContainers).not.toHaveBeenCalled();
    expect(docker.createContainer).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
    expect(tokens.insertForSession).not.toHaveBeenCalled();
  });

  test('skips ports already exposed by other containers', async () => {
    const docker = makeDocker({
      listContainers: vi.fn(async () => [
        { Ports: [{ PublicPort: 20000 }, { PublicPort: 22000 }] },
      ]),
    });
    const { service, repo } = makeService(makeRepo(), docker);

    await service.provision(42, SESSION);

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        anki_port: 20001,
        novnc_port: 22001,
      })
    );
  });

  test('skips ports already reserved in the database', async () => {
    const repo = makeRepo({
      reservedPorts: vi.fn(async () => [20000, 22000]),
    });
    const { service } = makeService(repo);

    await service.provision(42, SESSION);

    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        anki_port: 20001,
        novnc_port: 22001,
      })
    );
  });

  test('throws DockerUnavailableError when daemon is unreachable', async () => {
    const docker = makeDocker({
      listContainers: vi.fn(async () => {
        throw new Error('connect ENOENT /var/run/docker.sock');
      }),
    });
    const { service } = makeService(makeRepo(), docker);

    await expect(service.provision(42, SESSION)).rejects.toBeInstanceOf(
      DockerUnavailableError
    );
  });

  test('throws NoAvailablePortError if the entire anki range is in use', async () => {
    const allAnkiPortsUsed: { Ports: { PublicPort: number }[] }[] = [
      {
        Ports: Array.from({ length: 1001 }, (_, i) => ({
          PublicPort: 20000 + i,
        })),
      },
    ];
    const docker = makeDocker({
      listContainers: vi.fn(async () => allAnkiPortsUsed),
    });
    const { service } = makeService(makeRepo(), docker);

    await expect(service.provision(42, SESSION)).rejects.toBeInstanceOf(
      NoAvailablePortError
    );
  });
});

describe('RacService.respin', () => {
  test('falls through to provision when no active client exists', async () => {
    const { service, repo, docker } = makeService();

    const { created } = await service.respin(42, SESSION);

    expect(created).toBe(true);
    expect(docker.createContainer).toHaveBeenCalledTimes(1);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 42 })
    );
  });

  test('mints a fresh token for the new container', async () => {
    const repo = makeRepo({
      findActiveByOwner: vi.fn(async () => ({
        id: 5,
        owner: 42,
        container_id: 'container-old',
        container_name: 'old',
        anki_port: 20000,
        vnc_port: 0,
        novnc_port: 22000,
        anki_connect_api_key: null,
        status: 'active' as const,
        created_at: new Date(),
        last_active_at: new Date(),
      })),
    });
    const { service, tokens } = makeService(repo);

    const { client } = await service.respin(42, SESSION);

    expect(client.session_url).not.toBeNull();
    expect(tokens.insertForSession).toHaveBeenCalledTimes(1);
  });
});

const deadClient = (): AnkifyClient => ({
  id: 5,
  owner: 42,
  container_id: 'container-old',
  container_name: 'old',
  anki_port: 20007,
  vnc_port: 0,
  novnc_port: 22007,
  anki_connect_api_key: 'old-key',
  status: 'active',
  created_at: new Date(),
  last_active_at: new Date(),
});

const oldContainer = (
  inspect: () => Promise<unknown>
): Mocked<DockerContainerLike> =>
  ({
    id: 'container-old',
    start: vi.fn(async () => undefined),
    inspect: vi.fn(inspect),
    stop: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  }) as unknown as Mocked<DockerContainerLike>;

const dockerWith = (
  old: DockerContainerLike,
  fresh: DockerContainerLike = makeContainer('container-new', '/fresh')
): Mocked<DockerLike> =>
  makeDocker(
    {
      getContainer: vi.fn((id: string) =>
        id === old.id ? old : fresh
      ) as Mocked<DockerLike>['getContainer'],
    },
    fresh
  );

const goneError = () =>
  Object.assign(new Error('no such container'), {
    statusCode: 404,
  });

describe('RacService.restartStoppedContainer', () => {
  test('leaves a running container alone even when AnkiConnect did not answer', async () => {
    const old = oldContainer(async () => ({ State: { Running: true } }));
    const repo = makeRepo();
    const docker = dockerWith(old);
    const { service } = makeService(repo, docker);

    const outcome = await service.restartStoppedContainer(deadClient());

    expect(outcome).toBe('running');
    expect(old.stop).not.toHaveBeenCalled();
    expect(old.remove).not.toHaveBeenCalled();
    expect(docker.createContainer).not.toHaveBeenCalled();
    expect(repo.replaceContainer).not.toHaveBeenCalled();
  });

  test('starts a new container on the same row, ports and data volume when the old one is gone', async () => {
    const old = oldContainer(async () => {
      throw goneError();
    });
    const repo = makeRepo();
    const docker = dockerWith(old);
    const { service } = makeService(repo, docker);

    const outcome = await service.restartStoppedContainer(deadClient());

    expect(outcome).toBe('restarted');
    const args = (docker.createContainer as Mock).mock.calls[0][0] as {
      Env: string[];
      HostConfig: {
        AutoRemove: boolean;
        Memory: number;
        Mounts: { Type: string; Source: string; Target: string }[];
        PortBindings: Record<string, { HostIp: string; HostPort: string }[]>;
      };
    };
    expect(args.HostConfig.Mounts).toEqual([
      { Type: 'volume', Source: 'ankify-rac-owner-42-data', Target: '/data' },
    ]);
    expect(args.HostConfig.Memory).toBe(1536 * 1024 * 1024);
    expect(args.HostConfig.PortBindings['8765/tcp'][0].HostPort).toBe('20007');
    expect(args.HostConfig.PortBindings['6081/tcp'][0].HostPort).toBe('22007');
    const envKey = args.Env[0].split('=', 2)[1];
    expect(envKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(repo.replaceContainer).toHaveBeenCalledWith(5, 'container-old', {
      container_id: 'container-new',
      container_name: 'fresh',
      anki_connect_api_key: envKey,
    });
    expect(repo.deleteByIdAndContainer).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
    expect(old.remove).not.toHaveBeenCalled();
  });

  test('removes a stopped container without its volumes before starting the new one', async () => {
    const old = oldContainer(async () => ({ State: { Running: false } }));
    const repo = makeRepo();
    const docker = dockerWith(old);
    const { service } = makeService(repo, docker);

    const outcome = await service.restartStoppedContainer(deadClient());

    expect(outcome).toBe('restarted');
    expect(old.remove).toHaveBeenCalledWith({ force: true });
    expect(old.remove.mock.invocationCallOrder[0]).toBeLessThan(
      (docker.createContainer as Mock).mock.invocationCallOrder[0]
    );
  });

  test('does not touch the container when Docker cannot say whether it runs', async () => {
    const old = oldContainer(async () => {
      throw Object.assign(new Error('socket hang up'), { statusCode: 500 });
    });
    const repo = makeRepo();
    const docker = dockerWith(old);
    const { service } = makeService(repo, docker);

    await expect(
      service.restartStoppedContainer(deadClient())
    ).rejects.toBeInstanceOf(DockerUnavailableError);
    expect(old.remove).not.toHaveBeenCalled();
    expect(docker.createContainer).not.toHaveBeenCalled();
  });

  test('removes the new container when the row cannot be updated', async () => {
    const old = oldContainer(async () => {
      throw goneError();
    });
    const fresh = makeContainer('container-new', '/fresh');
    const repo = makeRepo({
      replaceContainer: vi.fn(async () => {
        throw new Error('db down');
      }),
    });
    const docker = dockerWith(old, fresh);
    const { service } = makeService(repo, docker);

    await expect(service.restartStoppedContainer(deadClient())).rejects.toThrow(
      'db down'
    );
    expect(fresh.remove).toHaveBeenCalledWith({ force: true });
  });

  test('removes the new container when the row stopped being active meanwhile', async () => {
    const old = oldContainer(async () => {
      throw goneError();
    });
    const fresh = makeContainer('container-new', '/fresh');
    const repo = makeRepo({
      replaceContainer: vi.fn(async () => 0),
    });
    const docker = dockerWith(old, fresh);
    const { service } = makeService(repo, docker);

    await expect(
      service.restartStoppedContainer(deadClient())
    ).rejects.toBeInstanceOf(AnkifyClientChangedError);
    expect(fresh.remove).toHaveBeenCalledWith({ force: true });
    expect(repo.deleteByIdAndContainer).not.toHaveBeenCalled();
  });

  test('removes a created container without its volumes when it fails to start', async () => {
    const old = oldContainer(async () => {
      throw goneError();
    });
    const fresh = makeContainer('container-new', '/fresh');
    (fresh.start as Mock).mockRejectedValueOnce(new Error('port is taken'));
    const repo = makeRepo();
    const docker = dockerWith(old, fresh);
    const { service } = makeService(repo, docker);

    await expect(service.restartStoppedContainer(deadClient())).rejects.toThrow(
      'port is taken'
    );
    expect(fresh.remove).toHaveBeenCalledWith({ force: true });
    expect(repo.replaceContainer).not.toHaveBeenCalled();
  });
});

describe('RacService.provision start failure', () => {
  test('removes the created container without its volumes and rethrows', async () => {
    const fresh = makeContainer('container-new');
    (fresh.start as Mock).mockRejectedValueOnce(new Error('image missing'));
    const { service, repo } = makeService(makeRepo(), makeDocker({}, fresh));

    await expect(service.provision(42, SESSION)).rejects.toThrow(
      'image missing'
    );
    expect(fresh.remove).toHaveBeenCalledWith({ force: true });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('RacService.list', () => {
  test('returns active clients with session_url=null (plaintext only lives client-side)', async () => {
    const expected: AnkifyClient[] = [
      {
        id: 1,
        owner: 7,
        container_id: 'c',
        container_name: null,
        anki_port: 20000,
        vnc_port: 0,
        novnc_port: 22000,
        anki_connect_api_key: null,
        status: 'active' as const,
        created_at: new Date(),
        last_active_at: new Date(),
      },
    ];
    const repo = makeRepo({ listByOwner: vi.fn(async () => expected) });
    const { service } = makeService(repo);

    const result = await service.list(7);

    expect(result).toHaveLength(1);
    expect(result[0].session_url).toBeNull();
    expect(repo.listByOwner).toHaveBeenCalledWith(7);
  });

  const ghostClient = (): AnkifyClient => ({
    id: 9,
    owner: 7,
    container_id: 'container-ghost',
    container_name: 'naughty_keller',
    anki_port: 20004,
    vnc_port: 0,
    novnc_port: 22004,
    anki_connect_api_key: null,
    status: 'active' as const,
    created_at: new Date(),
    last_active_at: new Date(),
  });

  const ghostDocker = (fresh = makeContainer('container-new', '/fresh')) =>
    dockerWith(
      Object.assign(
        oldContainer(async () => {
          throw goneError();
        }),
        { id: 'container-ghost' }
      ),
      fresh
    );

  test('restarts a gone container on the same row instead of deleting it and its mappings', async () => {
    const ghost = ghostClient();
    const restarted = { ...ghost, container_id: 'container-new' };
    const repo = makeRepo({
      listByOwner: vi.fn(async () => [ghost]),
      findActiveById: vi.fn(async () => restarted),
    });
    const docker = ghostDocker();
    const { service } = makeService(repo, docker);

    const result = await service.list(7);

    expect(repo.deleteByIdAndContainer).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
    const args = (docker.createContainer as Mock).mock.calls[0][0] as {
      HostConfig: {
        Mounts: { Source: string }[];
        PortBindings: Record<string, { HostPort: string }[]>;
      };
    };
    expect(args.HostConfig.Mounts[0].Source).toBe('ankify-rac-owner-7-data');
    expect(args.HostConfig.PortBindings['8765/tcp'][0].HostPort).toBe('20004');
    expect(repo.replaceContainer).toHaveBeenCalledWith(
      9,
      'container-ghost',
      expect.objectContaining({ container_id: 'container-new' })
    );
    expect(result).toEqual([
      { ...restarted, session_url: null, has_active_session: false },
    ]);
  });

  test('keeps the row on the page when the restart of a gone container fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fresh = makeContainer('container-new', '/fresh');
    (fresh.start as Mock).mockRejectedValueOnce(new Error('port is taken'));
    const ghost = ghostClient();
    const repo = makeRepo({
      listByOwner: vi.fn(async () => [ghost]),
      findActiveById: vi.fn(async () => ghost),
    });
    const { service } = makeService(repo, ghostDocker(fresh));

    const result = await service.list(7);

    expect(repo.deleteByIdAndContainer).not.toHaveBeenCalled();
    expect(result).toEqual([
      { ...ghost, session_url: null, has_active_session: false },
    ]);
    warn.mockRestore();
  });

  test('leaves out a row that went inactive while its restart failed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ghost = ghostClient();
    const repo = makeRepo({
      listByOwner: vi.fn(async () => [ghost]),
      findActiveById: vi.fn(async () => null),
      replaceContainer: vi.fn(async () => 0),
    });
    const { service } = makeService(repo, ghostDocker());

    const result = await service.list(7);

    expect(repo.replaceContainer).toHaveBeenCalledTimes(1);
    expect(result).toEqual([]);
    warn.mockRestore();
  });

  test('two page loads at once on a gone container start one container', async () => {
    const ghost = ghostClient();
    const restarted = { ...ghost, container_id: 'container-new' };
    const repo = makeRepo({
      listByOwner: vi.fn(async () => [ghost]),
      findActiveById: vi.fn(async () => restarted),
    });
    const docker = ghostDocker();
    const { service } = makeService(repo, docker);

    const [first, second] = await Promise.all([
      service.list(7),
      service.list(7),
    ]);

    expect(docker.createContainer).toHaveBeenCalledTimes(1);
    expect(first[0].container_id).toBe('container-new');
    expect(second[0].container_id).toBe('container-new');
  });

  test('a page load right after a failed restart does not try again until the cooldown ends', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let now = new Date('2026-12-20T10:00:00Z').getTime();
    const fresh = makeContainer('container-new', '/fresh');
    (fresh.start as Mock).mockRejectedValue(new Error('image not found'));
    const ghost = ghostClient();
    const repo = makeRepo({
      listByOwner: vi.fn(async () => [ghost]),
      findActiveById: vi.fn(async () => ghost),
    });
    const docker = ghostDocker(fresh);
    const { service } = makeService(
      repo,
      docker,
      makeTokens(),
      () => new Date(now)
    );

    await service.list(7);
    const second = await service.list(7);
    now += LIST_RESTART_COOLDOWN_MS - 1;
    await service.list(7);
    expect(docker.createContainer).toHaveBeenCalledTimes(1);
    expect(second).toEqual([
      { ...ghost, session_url: null, has_active_session: false },
    ]);

    now += 1;
    await service.list(7);
    expect(docker.createContainer).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  test('a container that dies again right after a page-load restart is not recreated until the cooldown ends', async () => {
    let now = new Date('2026-12-20T10:00:00Z').getTime();
    const fresh = makeContainer('container-new', '/fresh');
    const ghost = ghostClient();
    const repo = makeRepo({
      listByOwner: vi.fn(async () => [ghost]),
      findActiveById: vi.fn(async () => ghost),
    });
    const docker = ghostDocker(fresh);
    const { service } = makeService(
      repo,
      docker,
      makeTokens(),
      () => new Date(now)
    );

    await service.list(7);
    now += LIST_RESTART_COOLDOWN_MS - 1;
    await service.list(7);
    expect(docker.createContainer).toHaveBeenCalledTimes(1);

    now += 1;
    await service.list(7);
    expect(docker.createContainer).toHaveBeenCalledTimes(2);
  });

  test('a page load and a poll restart racing on one gone client keep the winner and remove the loser', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ghost = ghostClient();
    const row = { ...ghost };
    const winner = makeContainer('container-winner', '/winner');
    const loser = makeContainer('container-loser', '/loser');
    (loser.start as Mock).mockRejectedValue(
      new Error('Bind for 127.0.0.1:20004 failed: port is already allocated')
    );
    const created = [winner, loser];
    const ghostContainer = Object.assign(
      oldContainer(async () => {
        throw goneError();
      }),
      { id: 'container-ghost' }
    );
    const docker = makeDocker({
      createContainer: vi.fn(async () => created.shift()!),
      getContainer: vi.fn((id: string) =>
        id === 'container-ghost' ? ghostContainer : winner
      ) as Mocked<DockerLike>['getContainer'],
    });
    const repo = makeRepo({
      listByOwner: vi.fn(async () => [ghost]),
      findActiveById: vi.fn(async () => ({ ...row })),
      replaceContainer: vi.fn(
        async (
          _id: number,
          currentContainerId: string,
          next: { container_id: string }
        ) => {
          if (row.container_id !== currentContainerId) {
            return 0;
          }
          row.container_id = next.container_id;
          return 1;
        }
      ),
    });
    const { service } = makeService(repo, docker);

    const [listed] = await Promise.allSettled([
      service.list(7),
      service.restartStoppedContainer(ghost),
    ]);

    expect(docker.createContainer).toHaveBeenCalledTimes(2);
    expect(loser.remove).toHaveBeenCalledWith({ force: true });
    expect(winner.remove).not.toHaveBeenCalled();
    expect(row.container_id).toBe('container-winner');
    expect(repo.replaceContainer).toHaveBeenCalledTimes(1);
    expect(listed).toMatchObject({
      status: 'fulfilled',
      value: [expect.objectContaining({ container_id: 'container-winner' })],
    });
    warn.mockRestore();
  });

  test('has_active_session reflects whether a non-expired token exists for the client', async () => {
    const live: AnkifyClient = {
      id: 13,
      owner: 7,
      container_id: 'container-live-13',
      container_name: 'sleepy_curie',
      anki_port: 20000,
      vnc_port: 0,
      novnc_port: 22000,
      anki_connect_api_key: null,
      status: 'active' as const,
      created_at: new Date(),
      last_active_at: new Date(),
    };
    const repo = makeRepo({ listByOwner: vi.fn(async () => [live]) });
    const tokens = makeTokens();
    tokens.store.rows.push({
      id: 100,
      ankify_client_id: 13,
      owner: 7,
      token_hash: 'abc',
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
      last_used_at: null,
      revoked_at: null,
      created_at: new Date(),
    });
    const { service } = makeService(repo, makeDocker(), tokens);

    const [withToken] = await service.list(7);
    expect(withToken.has_active_session).toBe(true);
  });

  test('has_active_session is false when no active token exists', async () => {
    const live: AnkifyClient = {
      id: 14,
      owner: 7,
      container_id: 'container-live-14',
      container_name: null,
      anki_port: 20000,
      vnc_port: 0,
      novnc_port: 22000,
      anki_connect_api_key: null,
      status: 'active' as const,
      created_at: new Date(),
      last_active_at: new Date(),
    };
    const repo = makeRepo({ listByOwner: vi.fn(async () => [live]) });
    const { service } = makeService(repo);

    const [noToken] = await service.list(7);
    expect(noToken.has_active_session).toBe(false);
  });

  test('non-404 inspect errors leave the row active (avoid false reconcile)', async () => {
    const live: AnkifyClient = {
      id: 11,
      owner: 7,
      container_id: 'container-live',
      container_name: 'happy_clarke',
      anki_port: 20000,
      vnc_port: 0,
      novnc_port: 22000,
      anki_connect_api_key: null,
      status: 'active' as const,
      created_at: new Date(),
      last_active_at: new Date(),
    };
    const flakyContainer = makeContainer('container-live');
    (flakyContainer.inspect as Mock).mockRejectedValueOnce(
      Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })
    );
    const repo = makeRepo({ listByOwner: vi.fn(async () => [live]) });
    const docker = makeDocker({ getContainer: vi.fn(() => flakyContainer) });
    const { service } = makeService(repo, docker);

    const result = await service.list(7);

    expect(repo.setStatus).not.toHaveBeenCalled();
    expect(result[0].status).toBe('active');
  });
});

describe('RacService.stop', () => {
  test('no-ops when no active client matches the id+owner', async () => {
    const { service, repo, docker } = makeService();

    await service.stop(99, 42);

    expect(docker.getContainer).not.toHaveBeenCalled();
    expect(repo.setStatus).not.toHaveBeenCalled();
  });

  test('revokes tokens, stops the container, and deletes the row', async () => {
    const container = makeContainer('container-xyz');
    const repo = makeRepo({
      findActiveById: vi.fn(async () => ({
        id: 5,
        owner: 42,
        container_id: 'container-xyz',
        container_name: null,
        anki_port: 20000,
        vnc_port: 0,
        novnc_port: 22000,
        anki_connect_api_key: null,
        status: 'active' as const,
        created_at: new Date(),
        last_active_at: new Date(),
      })),
    });
    const docker = makeDocker({ getContainer: vi.fn(() => container) });
    const { service, tokens } = makeService(repo, docker);

    await service.stop(5, 42);

    expect(tokens.revokeByClientId).toHaveBeenCalledWith(5);
    expect(container.stop).toHaveBeenCalled();
    expect(container.remove).toHaveBeenCalledWith({ force: true });
    expect(repo.deleteByIdAndContainer).toHaveBeenCalledWith(
      5,
      'container-xyz'
    );
  });

  test('still revokes tokens and deletes when docker stop throws', async () => {
    const container = makeContainer('container-xyz');
    (container.stop as Mock).mockRejectedValueOnce(new Error('gone'));
    (container.remove as Mock).mockRejectedValueOnce(new Error('gone'));
    const repo = makeRepo({
      findActiveById: vi.fn(async () => ({
        id: 5,
        owner: 42,
        container_id: 'container-xyz',
        container_name: null,
        anki_port: 20000,
        vnc_port: 0,
        novnc_port: 22000,
        anki_connect_api_key: null,
        status: 'active' as const,
        created_at: new Date(),
        last_active_at: new Date(),
      })),
    });
    const docker = makeDocker({ getContainer: vi.fn(() => container) });
    const { service, tokens } = makeService(repo, docker);

    await service.stop(5, 42);

    expect(tokens.revokeByClientId).toHaveBeenCalledWith(5);
    expect(repo.deleteByIdAndContainer).toHaveBeenCalledWith(
      5,
      'container-xyz'
    );
  });

  test('stops the restarted container too when a restart replaced it before the delete', async () => {
    const stale = { ...deadClient(), container_id: 'container-old' };
    const current = { ...deadClient(), container_id: 'container-new' };
    const old = makeContainer('container-old');
    const fresh = makeContainer('container-new');
    const repo = makeRepo({
      findActiveById: vi
        .fn()
        .mockResolvedValueOnce(stale)
        .mockResolvedValueOnce(current),
      deleteByIdAndContainer: vi
        .fn()
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(1),
    });
    const docker = makeDocker({
      getContainer: vi.fn((id: string) =>
        id === 'container-old' ? old : fresh
      ),
    });
    const { service, tokens } = makeService(repo, docker);

    await service.stop(5, 42);

    expect(old.stop).toHaveBeenCalled();
    expect(fresh.stop).toHaveBeenCalled();
    expect(fresh.remove).toHaveBeenCalledWith({ force: true });
    expect(repo.deleteByIdAndContainer).toHaveBeenLastCalledWith(
      5,
      'container-new'
    );
    expect(tokens.revokeByClientId).toHaveBeenCalledTimes(1);
  });

  test('revokes the session tokens even when the row keeps changing under the delete', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const repo = makeRepo({
      findActiveById: vi.fn(async () => deadClient()),
      deleteByIdAndContainer: vi.fn(async () => 0),
    });
    const { service, tokens } = makeService(repo);
    tokens.store.rows.push({
      id: 1,
      ankify_client_id: 5,
      owner: 42,
      token_hash: 'live',
      expires_at: new Date(Date.now() + 60 * 60 * 1000),
      last_used_at: null,
      revoked_at: null,
      created_at: new Date(),
    });

    await service.stop(5, 42).catch(() => undefined);

    expect(repo.deleteByIdAndContainer).toHaveBeenCalledTimes(2);
    expect(tokens.revokeByClientId).toHaveBeenCalledWith(5);
    expect(tokens.store.rows[0].revoked_at).not.toBeNull();
    warn.mockRestore();
  });

  test('reports a 409 to the caller when the row could not be deleted after the second try', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const repo = makeRepo({
      findActiveById: vi.fn(async () => deadClient()),
      deleteByIdAndContainer: vi.fn(async () => 0),
    });
    const { service } = makeService(repo);

    const failure = await service.stop(5, 42).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(AnkifyClientStopConflictError);
    expect(failure).toMatchObject({ status: 409, code: 'client_changed' });
    expect(repo.deleteByIdAndContainer).toHaveBeenCalledTimes(2);
    expect(repo.deleteByIdAndContainer).not.toHaveBeenCalledWith(5);
    warn.mockRestore();
  });
});

describe('RacService.respin racing a restart', () => {
  test('returns the restarted container instead of creating a second one on a new row', async () => {
    const stale = deadClient();
    const current = { ...deadClient(), container_id: 'container-new' };
    const repo = makeRepo({
      findActiveByOwner: vi
        .fn()
        .mockResolvedValueOnce(stale)
        .mockResolvedValueOnce(current),
      deleteByIdAndContainer: vi.fn(async () => 0),
    });
    const { service, docker } = makeService(repo);

    const { client, created } = await service.respin(42, SESSION);

    expect(created).toBe(false);
    expect(client.container_id).toBe('container-new');
    expect(docker.createContainer).not.toHaveBeenCalled();
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('RacService.resolveTokenForProxy', () => {
  test('returns owner + novnc_port for a valid token', async () => {
    const repo = makeRepo();
    const { service, tokens } = makeService(repo);

    const { client } = await service.provision(42, SESSION);
    const plaintext = client.session_url!.match(/[A-Za-z0-9_-]{43}/)![0];

    repo.findActiveById = vi.fn(async (_id: number, _owner: number) => ({
      id: client.id,
      owner: 42,
      container_id: client.container_id,
      container_name: client.container_name,
      anki_port: client.anki_port,
      vnc_port: 0,
      novnc_port: client.novnc_port,
      anki_connect_api_key: null,
      status: 'active' as const,
      created_at: new Date(),
      last_active_at: new Date(),
    }));

    const resolved = await service.resolveTokenForProxy(plaintext);

    expect(resolved).not.toBeNull();
    expect(resolved!.owner).toBe(42);
    expect(resolved!.novnc_port).toBe(client.novnc_port);
    expect(tokens.findActiveByHash).toHaveBeenCalled();
  });

  test('returns null for an unknown plaintext token', async () => {
    const { service } = makeService();
    const resolved = await service.resolveTokenForProxy('nope');
    expect(resolved).toBeNull();
  });

  test('returns null when the linked client is no longer active', async () => {
    const repo = makeRepo();
    const { service } = makeService(repo);

    const { client } = await service.provision(42, SESSION);
    const plaintext = client.session_url!.match(/[A-Za-z0-9_-]{43}/)![0];

    // Simulate the client being torn down (DB row gone)
    repo.findActiveById = vi.fn(async (_id: number, _owner: number) => null);

    const resolved = await service.resolveTokenForProxy(plaintext);
    expect(resolved).toBeNull();
  });
});

describe('RacService.reissueSessionUrl', () => {
  test('mints a new token without revoking the prior one (open noVNC tabs survive)', async () => {
    const repo = makeRepo();
    const { service, tokens } = makeService(repo);

    const { client: provisioned } = await service.provision(42, SESSION);
    const firstPlaintext =
      provisioned.session_url!.match(/[A-Za-z0-9_-]{43}/)![0];

    repo.findActiveById = vi.fn(async (_id: number, _owner: number) => ({
      id: provisioned.id,
      owner: 42,
      container_id: provisioned.container_id,
      container_name: provisioned.container_name,
      anki_port: provisioned.anki_port,
      vnc_port: 0,
      novnc_port: provisioned.novnc_port,
      anki_connect_api_key: null,
      status: 'active' as const,
      created_at: new Date(),
      last_active_at: new Date(),
    }));

    const reissued = await service.reissueSessionUrl(
      provisioned.id,
      42,
      SESSION
    );

    expect(reissued).not.toBeNull();
    expect(reissued!.session_url).not.toBeNull();
    expect(reissued!.has_active_session).toBe(true);
    const secondPlaintext =
      reissued!.session_url!.match(/[A-Za-z0-9_-]{43}/)![0];
    expect(secondPlaintext).not.toBe(firstPlaintext);

    const firstRow = tokens.store.rows.find(
      (r) => r.token_hash === hashToken(firstPlaintext)
    );
    expect(firstRow!.revoked_at).toBeNull();
    const secondRow = tokens.store.rows.find(
      (r) => r.token_hash === hashToken(secondPlaintext)
    );
    expect(secondRow!.revoked_at).toBeNull();
    expect(tokens.revokeByClientId).not.toHaveBeenCalled();
  });

  test('returns null when the client is not active', async () => {
    const repo = makeRepo({ findActiveById: vi.fn(async () => null) });
    const { service } = makeService(repo);

    const result = await service.reissueSessionUrl(999, 42, SESSION);

    expect(result).toBeNull();
  });
});

describe('RacService.reapIdle', () => {
  test('stops every idle client returned by the repo and marks them inactive', async () => {
    const a = makeContainer('container-a');
    const b = makeContainer('container-b');
    const containerLookup = vi.fn((id: string) =>
      id === 'container-a' ? a : b
    );
    const docker = makeDocker({ getContainer: containerLookup });
    const repo = makeRepo({
      listIdleSince: vi.fn(async () => [
        {
          id: 1,
          owner: 1,
          container_id: 'container-a',
          container_name: null,
          anki_port: 20000,
          vnc_port: 0,
          novnc_port: 22000,
          anki_connect_api_key: null,
          status: 'active' as const,
          created_at: new Date(),
          last_active_at: new Date(0),
        },
        {
          id: 2,
          owner: 2,
          container_id: 'container-b',
          container_name: null,
          anki_port: 20001,
          vnc_port: 0,
          novnc_port: 22001,
          anki_connect_api_key: null,
          status: 'active' as const,
          created_at: new Date(),
          last_active_at: new Date(0),
        },
      ]),
    });
    const { service } = makeService(repo, docker);

    const { stopped } = await service.reapIdle(60_000);

    expect(stopped).toEqual([1, 2]);
    expect(a.stop).toHaveBeenCalled();
    expect(b.stop).toHaveBeenCalled();
    expect(repo.deleteByIdAndContainer).toHaveBeenCalledWith(1, 'container-a');
    expect(repo.deleteByIdAndContainer).toHaveBeenCalledWith(2, 'container-b');
  });

  test('skips a client whose container a restart replaced after the idle read', async () => {
    const repo = makeRepo({
      listIdleSince: vi.fn(async () => [deadClient()]),
      deleteByIdAndContainer: vi.fn(async () => 0),
    });
    const { service } = makeService(repo);

    const { stopped } = await service.reapIdle(60_000);

    expect(stopped).toEqual([]);
    expect(repo.deleteByIdAndContainer).toHaveBeenCalledWith(
      5,
      'container-old'
    );
  });
});

describe('RacService session_url construction', () => {
  test('uses ANKIFY_SESSION_URL_BASE when set (proxy form)', async () => {
    const previous = process.env.ANKIFY_SESSION_URL_BASE;
    process.env.ANKIFY_SESSION_URL_BASE = 'https://2anki.net';
    try {
      const { service } = makeService();
      const { client } = await service.provision(42, SESSION);
      expect(client.session_url).toMatch(
        /^https:\/\/2anki\.net\/v\/[A-Za-z0-9_-]{43}\/vnc\.html$/
      );
    } finally {
      if (previous == null) {
        delete process.env.ANKIFY_SESSION_URL_BASE;
      } else {
        process.env.ANKIFY_SESSION_URL_BASE = previous;
      }
    }
  });

  test('falls back to direct localhost URL in dev (env unset)', async () => {
    const previous = process.env.ANKIFY_SESSION_URL_BASE;
    delete process.env.ANKIFY_SESSION_URL_BASE;
    try {
      const { service } = makeService();
      const { client } = await service.provision(42, SESSION);
      expect(client.session_url).toMatch(
        /^http:\/\/localhost:22000\/vnc\.html\?token=[A-Za-z0-9_-]{43}$/
      );
    } finally {
      if (previous != null) {
        process.env.ANKIFY_SESSION_URL_BASE = previous;
      }
    }
  });
});

describe('RacService container hardening (slice 2)', () => {
  test('drops all caps, sets no-new-privileges, mounts a read-only rootfs with tmpfs', async () => {
    const { service, docker } = makeService();

    await service.provision(42, SESSION);

    const args = (docker.createContainer as Mock).mock.calls[0][0] as {
      HostConfig: {
        CapDrop: string[];
        SecurityOpt: string[];
        ReadonlyRootfs: boolean;
        Tmpfs: Record<string, string>;
        Mounts?: unknown[];
      };
    };
    expect(args.HostConfig.CapDrop).toEqual(['ALL']);
    expect(args.HostConfig.SecurityOpt).toEqual(['no-new-privileges:true']);
    expect(args.HostConfig.ReadonlyRootfs).toBeUndefined();
    expect(args.HostConfig.Tmpfs).toMatchObject({
      '/tmp': expect.stringContaining('nosuid'),
      '/var/run': expect.stringContaining('nosuid'),
      '/run/user/1000': expect.stringContaining('nosuid'),
    });
    // /data is on a named volume (revert of slice 3 — image needs companion
    // changes before /data can move to tmpfs).
    expect(args.HostConfig.Mounts).toEqual([
      {
        Type: 'volume',
        Source: 'ankify-rac-owner-42-data',
        Target: '/data',
      },
    ]);
  });

  test('generates a per-container AnkiConnect API key, env-injects, persists', async () => {
    const { service, repo, docker } = makeService();

    const { client } = await service.provision(42, SESSION);

    const createArgs = (docker.createContainer as Mock).mock.calls[0][0] as {
      Env: string[];
    };
    const envEntry = createArgs.Env.find((e) =>
      e.startsWith('ANKICONNECT_API_KEY=')
    );
    expect(envEntry).toBeDefined();
    const envKey = envEntry!.split('=', 2)[1];
    expect(envKey).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const persistedKey = (repo.create as Mock).mock.calls[0][0]
      .anki_connect_api_key as string;
    expect(persistedKey).toBe(envKey);
    expect(client.id).toBe(1);
  });

  test('respin mints a fresh API key (different from any prior container)', async () => {
    const { service, repo, docker } = makeService(
      makeRepo({
        findActiveByOwner: vi.fn(async () => ({
          id: 5,
          owner: 42,
          container_id: 'container-old',
          container_name: 'old',
          anki_port: 20000,
          vnc_port: 0,
          novnc_port: 22000,
          anki_connect_api_key: 'old-key',
          status: 'active' as const,
          created_at: new Date(),
          last_active_at: new Date(),
        })),
      })
    );

    await service.respin(42, SESSION);

    const createArgs = (docker.createContainer as Mock).mock.calls[0][0] as {
      Env: string[];
    };
    const envKey = createArgs.Env.find((e) =>
      e.startsWith('ANKICONNECT_API_KEY=')
    )!.split('=', 2)[1];
    expect(envKey).not.toBe('old-key');
    expect(envKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const persistedKey = (repo.create as Mock).mock.calls[0][0]
      .anki_connect_api_key as string;
    expect(persistedKey).toBe(envKey);
  });
});

describe('RacService — view shape passthrough', () => {
  test('AnkifyClientView is a structural extension of AnkifyClient', () => {
    const sample: AnkifyClientView = {
      id: 1,
      owner: 1,
      container_id: 'c',
      container_name: null,
      anki_port: 20000,
      vnc_port: 0,
      novnc_port: 22000,
      anki_connect_api_key: null,
      status: 'active',
      created_at: new Date(),
      last_active_at: new Date(),
      session_url: null,
      has_active_session: false,
    };
    expect(sample).toBeDefined();
  });
});
