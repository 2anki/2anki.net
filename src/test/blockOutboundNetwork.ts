import net from 'node:net';

export const BLOCKED_CONNECTION_CODE = 'ERR_TEST_OUTBOUND_NETWORK';

const GUARD_STATE = Symbol.for('2anki.test.blockOutboundNetwork');

interface GuardState {
  blocked: string[];
}

type GuardedGlobal = typeof globalThis & { [GUARD_STATE]?: GuardState };

const LOOPBACK_NAMES = new Set(['localhost', '::1', '0.0.0.0', '::']);

export function isLoopbackHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (LOOPBACK_NAMES.has(bare) || bare.endsWith('.localhost')) return true;
  return /^(::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare);
}

function databaseHost(): string | null {
  const url = process.env.DATABASE_URL;
  if (url == null) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

interface ConnectTarget {
  host: string | null;
  port: string;
}

function connectTarget(args: unknown[]): ConnectTarget {
  const [first, second] = args;
  if (Array.isArray(first)) return connectTarget(first);
  if (
    typeof first === 'number' ||
    (typeof first === 'string' && /^\d+$/.test(first))
  ) {
    return {
      host: typeof second === 'string' ? second : 'localhost',
      port: String(first),
    };
  }
  if (first != null && typeof first === 'object') {
    const options = first as {
      host?: string;
      port?: number | string;
      path?: string;
    };
    if (options.path != null) return { host: null, port: '' };
    return {
      host: options.host || 'localhost',
      port: String(options.port ?? ''),
    };
  }
  return { host: null, port: '' };
}

export function isAllowedHost(host: string): boolean {
  return isLoopbackHost(host) || host.toLowerCase() === databaseHost();
}

function isAllowed(target: ConnectTarget): boolean {
  return target.host == null || isAllowedHost(target.host);
}

function guardState(): GuardState {
  const guarded = globalThis as GuardedGlobal;
  const existing = guarded[GUARD_STATE];
  if (existing != null) return existing;
  const state: GuardState = { blocked: [] };
  guarded[GUARD_STATE] = state;
  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(
    this: net.Socket,
    ...args: unknown[]
  ) {
    const target = connectTarget(args);
    if (isAllowed(target)) {
      return (
        originalConnect as (...connectArgs: unknown[]) => net.Socket
      ).apply(this, args);
    }
    const destination = `${target.host}:${target.port}`;
    state.blocked.push(destination);
    const refusal = Object.assign(
      new Error(
        `Tests may not open a connection to ${destination}. Stub the HTTP client at the module edge instead.`
      ),
      { code: BLOCKED_CONNECTION_CODE }
    );
    process.nextTick(() => this.destroy(refusal));
    return this;
  } as typeof net.Socket.prototype.connect;
  return state;
}

export function installOutboundNetworkGuard(): void {
  guardState();
}

export function takeBlockedConnections(): string[] {
  const state = guardState();
  const blocked = state.blocked;
  state.blocked = [];
  return blocked;
}

export function failOnBlockedConnections(): void {
  const blocked = takeBlockedConnections();
  if (blocked.length === 0) return;
  throw new Error(
    `This test tried to reach the network (${[...new Set(blocked)].join(', ')}). Stub the HTTP client at the module edge; see .claude/rules/testing.md.`
  );
}
