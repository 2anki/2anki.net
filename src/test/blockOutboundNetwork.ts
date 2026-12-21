import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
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

function refusal(message: string): Error {
  return Object.assign(new Error(message), { code: BLOCKED_CONNECTION_CODE });
}

type MethodTable = Record<string, unknown>;
type ResolverMethod = (this: unknown, ...args: unknown[]) => unknown;

interface ResolverSurface {
  label: string;
  table: MethodTable;
  form: 'callback' | 'promise';
}

function resolverSurfaces(): ResolverSurface[] {
  return [
    { label: 'dns', table: dns as unknown as MethodTable, form: 'callback' },
    {
      label: 'dns.promises',
      table: dns.promises as unknown as MethodTable,
      form: 'promise',
    },
    {
      label: 'dns.Resolver',
      table: dns.Resolver.prototype as unknown as MethodTable,
      form: 'callback',
    },
    {
      label: 'dns.promises.Resolver',
      table: dns.promises.Resolver.prototype as unknown as MethodTable,
      form: 'promise',
    },
  ];
}

export function isNameQuery(name: string): boolean {
  return (
    name === 'lookup' ||
    name === 'lookupService' ||
    name === 'reverse' ||
    name.startsWith('resolve')
  );
}

function mayQuery(method: string, host: string): boolean {
  if (method === 'lookup') {
    return host === '' || net.isIP(host) !== 0 || isAllowedHost(host);
  }
  if (method === 'lookupService') return isLoopbackHost(host);
  return false;
}

function missingCallback(): Error {
  return Object.assign(
    new TypeError('The "callback" argument must be of type function'),
    { code: 'ERR_INVALID_ARG_TYPE' }
  );
}

function guardResolverMethod(
  state: GuardState,
  surface: ResolverSurface,
  method: string
): void {
  const original = surface.table[method] as ResolverMethod;
  const label = `${surface.label}.${method}`;
  const guarded = function guardedResolverCall(
    this: unknown,
    ...args: unknown[]
  ) {
    const [host] = args;
    if (typeof host !== 'string' || mayQuery(method, host)) {
      return original.apply(this, args);
    }
    const callback = args[args.length - 1];
    if (surface.form === 'callback' && typeof callback !== 'function') {
      throw missingCallback();
    }
    state.blocked.push(`${label}(${host})`);
    const error = refusal(
      `Tests may not resolve ${host} through ${label}. Stub dns or the HTTP client at the module edge instead.`
    );
    if (surface.form === 'promise') return Promise.reject(error);
    if (typeof callback === 'function') process.nextTick(callback, error);
    return undefined;
  };
  for (const key of Object.getOwnPropertySymbols(original)) {
    const descriptor = Object.getOwnPropertyDescriptor(original, key);
    if (descriptor != null) Object.defineProperty(guarded, key, descriptor);
  }
  surface.table[method] = guarded;
}

function guardNameResolution(state: GuardState): void {
  for (const surface of resolverSurfaces()) {
    const methods = Object.getOwnPropertyNames(surface.table).filter(
      (name) => isNameQuery(name) && typeof surface.table[name] === 'function'
    );
    for (const method of methods) guardResolverMethod(state, surface, method);
  }
  syncBuiltinESMExports();
}

function guardState(): GuardState {
  const guarded = globalThis as GuardedGlobal;
  const existing = guarded[GUARD_STATE];
  if (existing != null) return existing;
  const state: GuardState = { blocked: [] };
  guarded[GUARD_STATE] = state;
  guardNameResolution(state);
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
    const error = refusal(
      `Tests may not open a connection to ${destination}. Stub the HTTP client at the module edge instead.`
    );
    process.nextTick(() => this.destroy(error));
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
