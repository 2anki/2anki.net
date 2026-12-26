import crypto from 'node:crypto';

import { AnkifyClient } from '../../entities/ankify';
import { AnkifyClientsRepositoryInterface } from '../../data_layer/ankify/AnkifyClientsRepository';
import { AnkifySessionTokensRepositoryInterface } from '../../data_layer/ankify/AnkifySessionTokensRepository';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';

export const ANKIFY_RAC_BASE_IMAGE = 'remote-anki-client:latest';

export const LIST_RESTART_COOLDOWN_MS = 5 * 60 * 1000;

const ANKI_PORT_RANGE: PortRange = { start: 20000, end: 21000 };
const NOVNC_PORT_RANGE: PortRange = { start: 22000, end: 23000 };

const CONTAINER_INTERNAL_ANKI_PORT = 8765;
const CONTAINER_INTERNAL_NOVNC_PORT = 6081;

const CONTAINER_MEMORY_BYTES = 1536 * 1024 * 1024;
const CONTAINER_CPU_QUOTA = 50_000;
const CONTAINER_CPU_PERIOD = 100_000;

const SESSION_TOKEN_BYTES = 32;
const SESSION_TOKEN_TTL_HOURS = 8;
const HOST_LOOPBACK = '127.0.0.1';

const ANKICONNECT_API_KEY_BYTES = 32;
const HARDENED_CAPS_DROP = ['ALL'] as const;
const HARDENED_SECURITY_OPT = ['no-new-privileges:true'] as const;
const HARDENED_TMPFS = {
  '/tmp': 'rw,nosuid,nodev,size=128m',
  '/var/run': 'rw,nosuid,nodev,size=8m',
  '/run/user/1000': 'rw,nosuid,nodev,size=32m',
} as const;

interface PortRange {
  start: number;
  end: number;
}

interface DockerPort {
  PublicPort?: number;
}

interface DockerContainerSummary {
  Ports?: DockerPort[];
}

export interface DockerContainerLike {
  id: string;
  start(): Promise<unknown>;
  inspect(): Promise<{ Name?: string; State?: { Running?: boolean } }>;
  stop(): Promise<unknown>;
  remove(opts?: { force?: boolean }): Promise<unknown>;
}

export interface DockerLike {
  listContainers(opts?: { all?: boolean }): Promise<DockerContainerSummary[]>;
  createContainer(opts: unknown): Promise<DockerContainerLike>;
  getContainer(id: string): DockerContainerLike;
}

export class DockerUnavailableError extends Error {
  constructor(cause: unknown) {
    super('Docker daemon is unavailable');
    this.name = 'DockerUnavailableError';
    if (cause instanceof Error) {
      this.stack = cause.stack;
    }
  }
}

export class AnkifyClientChangedError extends Error {
  constructor(clientId: number) {
    super(
      `Ankify client ${clientId} changed or went inactive meanwhile; removed the restarted container`
    );
    this.name = 'AnkifyClientChangedError';
  }
}

export class AnkifySessionEndedError extends HttpCodedError {
  constructor() {
    super(
      'Your session ended. Sign in again to open Anki.',
      401,
      'session_ended'
    );
  }
}

export class AnkifyClientStopConflictError extends HttpCodedError {
  constructor() {
    super(
      'Your Anki client changed while we were stopping it. Try again.',
      409,
      'client_changed'
    );
  }
}

export class NoAvailablePortError extends Error {
  constructor() {
    super('No available port in the configured range');
    this.name = 'NoAvailablePortError';
  }
}

export interface AnkifyClientView extends AnkifyClient {
  session_url: string | null;
  has_active_session: boolean;
}

export type ContainerRestart = 'running' | 'restarted';

type ContainerState = 'running' | 'stopped' | 'gone';

export interface ProvisionResult {
  client: AnkifyClientView;
  created: boolean;
}

export class RacService {
  private readonly listRestartsInFlight = new Map<number, Promise<void>>();

  private readonly listRestartAttemptedAt = new Map<number, number>();

  constructor(
    private readonly repo: AnkifyClientsRepositoryInterface,
    private readonly docker: DockerLike,
    private readonly tokens: AnkifySessionTokensRepositoryInterface,
    private readonly baseImage: string = ANKIFY_RAC_BASE_IMAGE,
    private readonly clock: () => Date = () => new Date()
  ) {}

  async provision(
    owner: number,
    sessionToken: string
  ): Promise<ProvisionResult> {
    console.info('[ankify-provision] start owner=%d', owner);
    let existing: AnkifyClient | null;
    try {
      existing = await this.repo.findActiveByOwner(owner);
    } catch (error) {
      console.error('[ankify-provision] findActiveByOwner failed:', error);
      throw error;
    }
    if (existing != null) {
      console.info(
        '[ankify-provision] returning existing client id=%d container=%s',
        existing.id,
        existing.container_id
      );
      const hasActive = await this.hasActiveSession(existing.id);
      return {
        client: {
          ...existing,
          session_url: null,
          has_active_session: hasActive,
        },
        created: false,
      };
    }

    let usedPorts: Set<number>;
    try {
      usedPorts = await this.collectUsedPorts();
      console.info(
        '[ankify-provision] used ports collected count=%d',
        usedPorts.size
      );
    } catch (error) {
      console.error('[ankify-provision] collectUsedPorts failed:', error);
      throw error;
    }

    let ankiPort: number;
    let novncPort: number;
    try {
      ankiPort = pickPort(ANKI_PORT_RANGE, usedPorts);
      novncPort = pickPort(NOVNC_PORT_RANGE, usedPorts);
      console.info(
        '[ankify-provision] picked ports anki=%d novnc=%d',
        ankiPort,
        novncPort
      );
    } catch (error) {
      console.error('[ankify-provision] pickPort failed:', error);
      throw error;
    }

    const ankiConnectApiKey = generateAnkiConnectApiKey();

    let container: DockerContainerLike;
    try {
      console.info(
        '[ankify-provision] creating container image=%s',
        this.baseImage
      );
      container = await this.createAndStartContainer(
        ankiPort,
        novncPort,
        ankifyVolumeNameForOwner(owner),
        ankiConnectApiKey
      );
      console.info('[ankify-provision] container started id=%s', container.id);
    } catch (error) {
      console.error(
        '[ankify-provision] createAndStartContainer failed:',
        error
      );
      throw error;
    }

    let containerName: string | null;
    try {
      const inspect = await container.inspect();
      containerName = stripLeadingSlash(inspect.Name);
      console.info(
        '[ankify-provision] inspect ok name=%s',
        containerName ?? 'null'
      );
    } catch (error) {
      console.warn('[ankify-provision] inspect failed (non-fatal):', error);
      containerName = null;
    }

    let client: AnkifyClient;
    try {
      client = await this.repo.create({
        owner,
        container_id: container.id,
        container_name: containerName,
        anki_port: ankiPort,
        vnc_port: 0,
        novnc_port: novncPort,
        anki_connect_api_key: ankiConnectApiKey,
      });
      console.info(
        '[ankify-provision] persisted row id=%d for owner=%d',
        client.id,
        owner
      );
    } catch (error) {
      console.error(
        '[ankify-provision] repo.create failed — attempting to stop the orphan container:',
        error
      );
      try {
        await container.stop();
        await container.remove({ force: true });
      } catch (cleanupError) {
        console.error(
          '[ankify-provision] orphan cleanup failed:',
          cleanupError
        );
      }
      throw error;
    }

    const sessionUrl = await this.mintSessionUrl(client, sessionToken);

    return {
      client: { ...client, session_url: sessionUrl, has_active_session: true },
      created: true,
    };
  }

  async respin(owner: number, sessionToken: string): Promise<ProvisionResult> {
    const existing = await this.repo.findActiveByOwner(owner);
    if (existing == null) {
      return this.provision(owner, sessionToken);
    }

    try {
      const oldContainer = this.docker.getContainer(existing.container_id);
      await oldContainer.stop().catch(() => undefined);
      await oldContainer.remove({ force: true }).catch(() => undefined);
    } catch {
      // Container might already be gone; proceed to create the new one.
    }
    const deleted = await this.repo.deleteByIdAndContainer(
      existing.id,
      existing.container_id
    );
    if (deleted === 0) {
      return this.provision(owner, sessionToken);
    }

    const usedPorts = await this.collectUsedPorts();
    const ankiPort = pickPort(ANKI_PORT_RANGE, usedPorts);
    const novncPort = pickPort(NOVNC_PORT_RANGE, usedPorts);
    const ankiConnectApiKey = generateAnkiConnectApiKey();

    const container = await this.createAndStartContainer(
      ankiPort,
      novncPort,
      ankifyVolumeNameForOwner(owner),
      ankiConnectApiKey
    );
    const inspect = await container.inspect().catch(() => ({}));
    const containerName = stripLeadingSlash(
      (inspect as { Name?: string }).Name
    );

    const client = await this.repo.create({
      owner,
      container_id: container.id,
      container_name: containerName,
      anki_port: ankiPort,
      vnc_port: 0,
      novnc_port: novncPort,
      anki_connect_api_key: ankiConnectApiKey,
    });

    const sessionUrl = await this.mintSessionUrl(client, sessionToken);

    return {
      client: { ...client, session_url: sessionUrl, has_active_session: true },
      created: true,
    };
  }

  async restartStoppedContainer(
    client: AnkifyClient
  ): Promise<ContainerRestart> {
    const old = this.docker.getContainer(client.container_id);
    const state = await this.containerState(old);
    if (state === 'running') {
      return 'running';
    }
    if (state === 'stopped') {
      await old.remove({ force: true }).catch(() => undefined);
    }

    const ankiConnectApiKey = generateAnkiConnectApiKey();
    const container = await this.createAndStartContainer(
      client.anki_port,
      client.novnc_port,
      ankifyVolumeNameForOwner(client.owner),
      ankiConnectApiKey
    );
    const inspect = await container
      .inspect()
      .catch(() => ({ Name: undefined }));
    let updatedRows: number;
    try {
      updatedRows = await this.repo.replaceContainer(
        client.id,
        client.container_id,
        {
          container_id: container.id,
          container_name: stripLeadingSlash(inspect.Name),
          anki_connect_api_key: ankiConnectApiKey,
        }
      );
    } catch (error) {
      await container.remove({ force: true }).catch(() => undefined);
      throw error;
    }
    if (updatedRows === 0) {
      await container.remove({ force: true }).catch(() => undefined);
      throw new AnkifyClientChangedError(client.id);
    }
    console.info(
      '[ankify-restart] restarted stopped container for client id=%d container=%s',
      client.id,
      container.id
    );
    return 'restarted';
  }

  private async containerState(
    container: DockerContainerLike
  ): Promise<ContainerState> {
    try {
      const inspect = await container.inspect();
      return inspect.State?.Running === false ? 'stopped' : 'running';
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) {
        return 'gone';
      }
      throw new DockerUnavailableError(error);
    }
  }

  async reapIdle(thresholdMs: number): Promise<{ stopped: number[] }> {
    const cutoff = new Date(this.clock().getTime() - thresholdMs);
    const idleClients = await this.repo.listIdleSince(cutoff);
    const stopped: number[] = [];
    for (const client of idleClients) {
      try {
        const container = this.docker.getContainer(client.container_id);
        await container.stop().catch(() => undefined);
        await container.remove({ force: true }).catch(() => undefined);
        const deleted = await this.repo.deleteByIdAndContainer(
          client.id,
          client.container_id
        );
        if (deleted > 0) {
          stopped.push(client.id);
        }
      } catch (error) {
        if (error instanceof DockerUnavailableError) {
          break;
        }
      }
    }
    return { stopped };
  }

  async list(owner: number): Promise<AnkifyClientView[]> {
    const clients = await this.repo.listByOwner(owner);
    const reconciled: AnkifyClientView[] = [];
    for (const client of clients) {
      if (client.status !== 'active') {
        reconciled.push({
          ...client,
          session_url: null,
          has_active_session: false,
        });
        continue;
      }
      try {
        const container = this.docker.getContainer(client.container_id);
        await container.inspect();
        const hasActive = await this.hasActiveSession(client.id);
        reconciled.push({
          ...client,
          session_url: null,
          has_active_session: hasActive,
        });
      } catch (error) {
        const statusCode = (error as { statusCode?: number }).statusCode;
        if (statusCode === 404) {
          const current = await this.restartGoneForList(client);
          if (current != null) {
            reconciled.push(current);
          }
        } else {
          console.warn(
            `[ankify] reconcile skipped for container ${client.container_id}:`,
            (error as Error).message ?? error
          );
          const hasActive = await this.hasActiveSession(client.id);
          reconciled.push({
            ...client,
            session_url: null,
            has_active_session: hasActive,
          });
        }
      }
    }
    return reconciled;
  }

  private async restartGoneForList(
    client: AnkifyClient
  ): Promise<AnkifyClientView | null> {
    if (this.isListRestartCoolingDown(client.owner)) {
      return this.viewWithoutSessionUrl(client);
    }
    await this.restartOncePerOwner(client);
    const current = await this.repo.findActiveById(client.id, client.owner);
    if (current == null) {
      return null;
    }
    return this.viewWithoutSessionUrl(current);
  }

  private isListRestartCoolingDown(owner: number): boolean {
    const attemptedAt = this.listRestartAttemptedAt.get(owner);
    return (
      attemptedAt != null &&
      this.clock().getTime() - attemptedAt < LIST_RESTART_COOLDOWN_MS
    );
  }

  private restartOncePerOwner(client: AnkifyClient): Promise<void> {
    const inFlight = this.listRestartsInFlight.get(client.owner);
    if (inFlight != null) {
      return inFlight;
    }
    const attempt = this.restartStoppedContainer(client)
      .then(() => {
        this.listRestartAttemptedAt.set(client.owner, this.clock().getTime());
      })
      .catch((error: unknown) => {
        console.warn(
          `[ankify-restart] could not restart the gone container of client ${client.id} from the list:`,
          (error as Error).message ?? error
        );
        if (!(error instanceof AnkifyClientChangedError)) {
          this.listRestartAttemptedAt.set(client.owner, this.clock().getTime());
        }
      })
      .finally(() => {
        this.listRestartsInFlight.delete(client.owner);
      });
    this.listRestartsInFlight.set(client.owner, attempt);
    return attempt;
  }

  private async viewWithoutSessionUrl(
    client: AnkifyClient
  ): Promise<AnkifyClientView> {
    const hasActive = await this.hasActiveSession(client.id);
    return { ...client, session_url: null, has_active_session: hasActive };
  }

  async reissueSessionUrl(
    id: number,
    owner: number,
    sessionToken: string
  ): Promise<AnkifyClientView | null> {
    const client = await this.repo.findActiveById(id, owner);
    if (client == null) {
      return null;
    }
    const sessionUrl = await this.mintSessionUrl(client, sessionToken);
    return { ...client, session_url: sessionUrl, has_active_session: true };
  }

  private async hasActiveSession(clientId: number): Promise<boolean> {
    const row = await this.tokens.findActiveByClientId(clientId);
    return row != null;
  }

  async stop(id: number, owner: number): Promise<void> {
    let client = await this.repo.findActiveById(id, owner);
    if (client == null) {
      return;
    }
    await this.tokens.revokeByClientId(client.id);
    const attempts = 2;
    for (let attempt = 0; attempt < attempts && client != null; attempt++) {
      if (await this.stopAndDelete(client)) {
        return;
      }
      client = await this.repo.findActiveById(id, owner);
    }
    if (client == null) {
      return;
    }
    console.warn(
      `[ankify] stop left client ${id} in place: its container kept changing`
    );
    throw new AnkifyClientStopConflictError();
  }

  private async stopAndDelete(client: AnkifyClient): Promise<boolean> {
    const container = this.docker.getContainer(client.container_id);
    try {
      await container.stop();
    } catch {
      // Container already stopped, removed, or unreachable — proceed to delete.
    }
    try {
      await container.remove({ force: true });
    } catch {
      // Same as above; AutoRemove may have already cleaned up.
    }
    const deleted = await this.repo.deleteByIdAndContainer(
      client.id,
      client.container_id
    );
    return deleted > 0;
  }

  async resolveTokenForProxy(plaintext: string): Promise<{
    ankify_client_id: number;
    owner: number;
    novnc_port: number;
    token_id: number;
  } | null> {
    const tokenHash = hashToken(plaintext);
    const token = await this.tokens.findActiveByHash(tokenHash);
    if (token == null) {
      return null;
    }
    const client = await this.repo.findActiveById(
      token.ankify_client_id,
      token.owner
    );
    if (client == null) {
      return null;
    }
    return {
      ankify_client_id: token.ankify_client_id,
      owner: token.owner,
      novnc_port: client.novnc_port,
      token_id: token.id,
    };
  }

  async touchTokenLastUsed(tokenId: number): Promise<void> {
    await this.tokens.touchLastUsed(tokenId);
  }

  private async mintSessionUrl(
    client: AnkifyClient,
    sessionToken: string
  ): Promise<string> {
    const plaintext = generateTokenPlaintext();
    const tokenHash = hashToken(plaintext);
    const expiresAt = new Date(
      this.clock().getTime() + SESSION_TOKEN_TTL_HOURS * 60 * 60 * 1000
    );
    const minted = await this.tokens.insertForSession(
      {
        ankify_client_id: client.id,
        owner: client.owner,
        token_hash: tokenHash,
        expires_at: expiresAt,
      },
      sessionToken
    );
    if (minted == null) {
      console.warn(
        '[ankify-session] refused a session link for owner=%d: sign-in session ended',
        client.owner
      );
      throw new AnkifySessionEndedError();
    }
    return buildSessionUrl(plaintext, client.novnc_port);
  }

  private async collectUsedPorts(): Promise<Set<number>> {
    const used = new Set<number>();
    let containers: DockerContainerSummary[];
    try {
      containers = await this.docker.listContainers({ all: false });
      console.info(
        '[ankify-provision] docker.listContainers ok count=%d',
        containers.length
      );
    } catch (error) {
      console.error('[ankify-provision] docker.listContainers threw:', error);
      throw new DockerUnavailableError(error);
    }

    for (const summary of containers) {
      if (summary.Ports == null) {
        continue;
      }
      for (const port of summary.Ports) {
        if (port.PublicPort != null) {
          used.add(port.PublicPort);
        }
      }
    }

    try {
      const reserved = await this.repo.reservedPorts();
      console.info(
        '[ankify-provision] db reserved ports count=%d',
        reserved.length
      );
      for (const port of reserved) {
        used.add(port);
      }
    } catch (error) {
      console.error('[ankify-provision] repo.reservedPorts threw:', error);
      throw error;
    }
    return used;
  }

  private async createAndStartContainer(
    ankiPort: number,
    novncPort: number,
    volumeName: string,
    ankiConnectApiKey: string
  ): Promise<DockerContainerLike> {
    const createOpts = {
      Image: this.baseImage,
      Env: [`ANKICONNECT_API_KEY=${ankiConnectApiKey}`],
      ExposedPorts: {
        [`${CONTAINER_INTERNAL_ANKI_PORT}/tcp`]: {},
        [`${CONTAINER_INTERNAL_NOVNC_PORT}/tcp`]: {},
      },
      HostConfig: {
        AutoRemove: true,
        Memory: CONTAINER_MEMORY_BYTES,
        CpuQuota: CONTAINER_CPU_QUOTA,
        CpuPeriod: CONTAINER_CPU_PERIOD,
        CapDrop: [...HARDENED_CAPS_DROP],
        SecurityOpt: [...HARDENED_SECURITY_OPT],
        Tmpfs: { ...HARDENED_TMPFS },
        Mounts: [
          {
            Type: 'volume',
            Source: volumeName,
            Target: '/data',
          },
        ],
        PortBindings: {
          [`${CONTAINER_INTERNAL_ANKI_PORT}/tcp`]: [
            { HostIp: HOST_LOOPBACK, HostPort: ankiPort.toString() },
          ],
          [`${CONTAINER_INTERNAL_NOVNC_PORT}/tcp`]: [
            { HostIp: HOST_LOOPBACK, HostPort: novncPort.toString() },
          ],
        },
      },
    };
    console.info(
      '[ankify-provision] docker.createContainer args:',
      JSON.stringify({ ...createOpts, Env: ['ANKICONNECT_API_KEY=<redacted>'] })
    );
    let container: DockerContainerLike;
    try {
      container = await this.docker.createContainer(createOpts);
      console.info(
        '[ankify-provision] docker.createContainer ok id=%s',
        container.id
      );
    } catch (error) {
      console.error('[ankify-provision] docker.createContainer threw:', error);
      throw error;
    }
    try {
      await container.start();
      console.info('[ankify-provision] container.start ok');
    } catch (error) {
      console.error('[ankify-provision] container.start threw:', error);
      await container.remove({ force: true }).catch(() => undefined);
      throw error;
    }
    return container;
  }
}

export const ankifyVolumeNameForOwner = (owner: number): string =>
  `ankify-rac-owner-${owner}-data`;

export const hashToken = (plaintext: string): string =>
  crypto.createHash('sha256').update(plaintext).digest('hex');

const generateTokenPlaintext = (): string =>
  crypto.randomBytes(SESSION_TOKEN_BYTES).toString('base64url');

const generateAnkiConnectApiKey = (): string =>
  crypto.randomBytes(ANKICONNECT_API_KEY_BYTES).toString('base64url');

const buildSessionUrl = (plaintext: string, novncPort: number): string => {
  const base = process.env.ANKIFY_SESSION_URL_BASE;
  if (base != null && base.length > 0) {
    const trimmed = base.replace(/\/$/, '');
    return `${trimmed}/v/${plaintext}/vnc.html`;
  }
  return `http://localhost:${novncPort}/vnc.html?token=${plaintext}`;
};

const pickPort = (range: PortRange, used: Set<number>): number => {
  for (let port = range.start; port <= range.end; port++) {
    if (!used.has(port)) {
      used.add(port);
      return port;
    }
  }
  throw new NoAvailablePortError();
};

const stripLeadingSlash = (value: string | undefined): string | null => {
  if (value == null) {
    return null;
  }
  return value.startsWith('/') ? value.slice(1) : value;
};
