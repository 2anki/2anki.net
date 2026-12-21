import dns from 'node:dns';
import * as dnsPromisesNamespace from 'node:dns/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import type { Mock } from 'vitest';

import {
  BLOCKED_CONNECTION_CODE,
  failOnBlockedConnections,
  installOutboundNetworkGuard,
  isAllowedHost,
  takeBlockedConnections,
} from './blockOutboundNetwork';

const DOCUMENTATION_ADDRESS = '203.0.113.7';
const GUARD_STATE = Symbol.for('2anki.test.blockOutboundNetwork');
const BLOCKED_NAME = 'outbound.example.invalid';
const STUB_ADDRESS = '192.0.2.10';

type MethodTable = Record<string, unknown>;
type QueryCallback = (error: NodeJS.ErrnoException | null) => void;

const RESOLVER_QUERY_METHODS = [
  'resolve',
  'resolve4',
  'resolve6',
  'resolveAny',
  'resolveCaa',
  'resolveCname',
  'resolveMx',
  'resolveNaptr',
  'resolveNs',
  'resolvePtr',
  'resolveSoa',
  'resolveSrv',
  'resolveTlsa',
  'resolveTxt',
  'reverse',
];

const MODULE_QUERY_METHODS = [
  'lookup',
  'lookupService',
  ...RESOLVER_QUERY_METHODS,
];

interface DnsSurface {
  label: string;
  table: MethodTable;
  form: 'callback' | 'promise';
  methods: string[];
}

function dnsSurfaces(): DnsSurface[] {
  return [
    {
      label: 'dns',
      table: dns as unknown as MethodTable,
      form: 'callback',
      methods: MODULE_QUERY_METHODS,
    },
    {
      label: 'dns.promises',
      table: dns.promises as unknown as MethodTable,
      form: 'promise',
      methods: MODULE_QUERY_METHODS,
    },
    {
      label: 'dns.Resolver',
      table: dns.Resolver.prototype as unknown as MethodTable,
      form: 'callback',
      methods: RESOLVER_QUERY_METHODS,
    },
    {
      label: 'dns.promises.Resolver',
      table: dns.promises.Resolver.prototype as unknown as MethodTable,
      form: 'promise',
      methods: RESOLVER_QUERY_METHODS,
    },
  ];
}

function everyQueryMethodName(surface: DnsSurface): string[] {
  const exposed = Object.getOwnPropertyNames(surface.table).filter(
    (name) =>
      typeof surface.table[name] === 'function' &&
      (name === 'lookup' ||
        name === 'lookupService' ||
        name === 'reverse' ||
        name.startsWith('resolve'))
  );
  return [...new Set([...surface.methods, ...exposed])];
}

function currentQueryMethods(): Map<string, unknown> {
  return new Map(
    dnsSurfaces().flatMap((surface) =>
      surface.methods.map(
        (name) => [`${surface.label}.${name}`, surface.table[name]] as const
      )
    )
  );
}

function stubFor(surface: DnsSurface, original: object): Mock {
  const stub =
    surface.form === 'promise'
      ? vi.fn(async () => STUB_ADDRESS)
      : vi.fn((...args: unknown[]) => {
          const callback = args[args.length - 1];
          if (typeof callback === 'function') {
            process.nextTick(callback, null, STUB_ADDRESS, 4);
          }
        });
  for (const key of Object.getOwnPropertySymbols(original)) {
    const descriptor = Object.getOwnPropertyDescriptor(original, key);
    if (descriptor != null) Object.defineProperty(stub, key, descriptor);
  }
  return stub;
}

const guardedGlobal = globalThis as unknown as Record<symbol, unknown>;
const stubs = new Map<string, Mock>();

function swapInStubbedResolvers(): () => void {
  const savedState = guardedGlobal[GUARD_STATE];
  const savedConnect = net.Socket.prototype.connect;
  const saved = dnsSurfaces().flatMap((surface) =>
    everyQueryMethodName(surface).map((name) => ({
      surface,
      name,
      value: surface.table[name] as object,
    }))
  );
  stubs.clear();
  for (const { surface, name, value } of saved) {
    const stub = stubFor(surface, value);
    stubs.set(`${surface.label}.${name}`, stub);
    surface.table[name] = stub;
  }
  delete guardedGlobal[GUARD_STATE];
  return () => {
    for (const { surface, name, value } of saved) surface.table[name] = value;
    net.Socket.prototype.connect = savedConnect;
    guardedGlobal[GUARD_STATE] = savedState;
    syncBuiltinESMExports();
  };
}

function stubbed(key: string): Mock {
  const stub = stubs.get(key);
  if (stub == null) throw new Error(`No resolver stub for ${key}`);
  return stub;
}

function callbackOutcome(
  query: (callback: QueryCallback) => void
): Promise<string> {
  return new Promise((resolve) =>
    query((error) => resolve(error?.code ?? 'answered'))
  );
}

function connectionOutcome(socket: net.Socket): Promise<string> {
  return new Promise((resolve) => {
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', (error: NodeJS.ErrnoException) =>
      resolve(error.code ?? 'error')
    );
  });
}

describe('outbound network guard in the server test setup', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('refuses a connection to a public address and records it for the failing hook', async () => {
    const outcome = connectionOutcome(
      net.connect({ host: DOCUMENTATION_ADDRESS, port: 443 })
    );

    expect(await outcome).toBe(BLOCKED_CONNECTION_CODE);
    expect(takeBlockedConnections()).toEqual([`${DOCUMENTATION_ADDRESS}:443`]);
  });

  it('refuses an http request to a public host before any lookup or handshake', async () => {
    const outcome = new Promise<string>((resolve) => {
      http
        .get({ host: DOCUMENTATION_ADDRESS, port: 80, path: '/' })
        .once('error', (error: NodeJS.ErrnoException) =>
          resolve(error.code ?? 'error')
        );
    });

    expect(await outcome).toBe(BLOCKED_CONNECTION_CODE);
    expect(takeBlockedConnections()).toEqual([`${DOCUMENTATION_ADDRESS}:80`]);
  });

  it('lets a connection to a local server through', async () => {
    const server = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    const { port } = server.address() as AddressInfo;

    const outcome = await connectionOutcome(
      net.connect({ host: '127.0.0.1', port })
    );
    await new Promise((resolve) => server.close(resolve));

    expect(outcome).toBe('connected');
    expect(takeBlockedConnections()).toEqual([]);
  });

  it.each([
    ['localhost', true],
    ['127.0.0.1', true],
    ['127.10.0.3', true],
    ['::1', true],
    ['[::1]', true],
    ['::ffff:127.0.0.1', true],
    ['api.notion.com', false],
    ['10.0.0.5', false],
    ['127.0.0.1.example.com', false],
  ])('treats %s as allowed: %s', (host, allowed) => {
    expect(isAllowedHost(host)).toBe(allowed);
  });

  it('allows the database host of an integration run', () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://user@db.internal:5432/n');

    expect(isAllowedHost('db.internal')).toBe(true);
    expect(isAllowedHost('other.internal')).toBe(false);
  });
});

describe('outbound network guard over name resolution', () => {
  let restoreResolvers: () => void = () => undefined;

  beforeEach(() => {
    restoreResolvers = swapInStubbedResolvers();
    installOutboundNetworkGuard();
  });

  afterEach(() => {
    try {
      failOnBlockedConnections();
    } finally {
      restoreResolvers();
      vi.unstubAllEnvs();
    }
  });

  it('puts a guard in front of every resolver entry point', () => {
    const unguarded = [...currentQueryMethods()]
      .filter(([key, method]) => method === stubbed(key))
      .map(([key]) => key);

    expect(unguarded).toEqual([]);
  });

  it('keeps the same guards when installed a second time', () => {
    const guards = currentQueryMethods();

    installOutboundNetworkGuard();

    const replaced = [...currentQueryMethods()]
      .filter(([key, method]) => method !== guards.get(key))
      .map(([key]) => key);
    expect(replaced).toEqual([]);
  });

  const promiseQueries: Array<[string, string, () => Promise<unknown>]> = [
    [
      'dns.promises.lookup',
      BLOCKED_NAME,
      () => dns.promises.lookup(BLOCKED_NAME, { all: true, verbatim: true }),
    ],
    [
      'dns.promises.resolve4',
      BLOCKED_NAME,
      () => dns.promises.resolve4(BLOCKED_NAME),
    ],
    [
      'dns.promises.resolve4',
      'localhost',
      () => dns.promises.resolve4('localhost'),
    ],
    [
      'dns.promises.resolveMx',
      BLOCKED_NAME,
      () => dns.promises.resolveMx(BLOCKED_NAME),
    ],
    [
      'dns.promises.reverse',
      DOCUMENTATION_ADDRESS,
      () => dns.promises.reverse(DOCUMENTATION_ADDRESS),
    ],
    [
      'dns.promises.lookupService',
      DOCUMENTATION_ADDRESS,
      () => dns.promises.lookupService(DOCUMENTATION_ADDRESS, 443),
    ],
    [
      'dns.promises.Resolver.resolveMx',
      BLOCKED_NAME,
      () => new dns.promises.Resolver().resolveMx(BLOCKED_NAME),
    ],
  ];

  it.each(promiseQueries)(
    'refuses %s of %s before it reaches the resolver and records it',
    async (label, host, query) => {
      await expect(query()).rejects.toMatchObject({
        code: BLOCKED_CONNECTION_CODE,
      });
      expect(stubbed(label)).not.toHaveBeenCalled();
      expect(takeBlockedConnections()).toEqual([`${label}(${host})`]);
    }
  );

  const callbackQueries: Array<
    [string, string, (callback: QueryCallback) => void]
  > = [
    [
      'dns.resolve4',
      BLOCKED_NAME,
      (callback) => dns.resolve4(BLOCKED_NAME, callback),
    ],
    [
      'dns.resolveTxt',
      BLOCKED_NAME,
      (callback) => dns.resolveTxt(BLOCKED_NAME, callback),
    ],
    [
      'dns.reverse',
      DOCUMENTATION_ADDRESS,
      (callback) => dns.reverse(DOCUMENTATION_ADDRESS, callback),
    ],
    [
      'dns.lookupService',
      DOCUMENTATION_ADDRESS,
      (callback) => dns.lookupService(DOCUMENTATION_ADDRESS, 443, callback),
    ],
    [
      'dns.Resolver.resolveTxt',
      BLOCKED_NAME,
      (callback) => new dns.Resolver().resolveTxt(BLOCKED_NAME, callback),
    ],
  ];

  it.each(callbackQueries)(
    'refuses callback %s of %s before it reaches the resolver and records it',
    async (label, host, query) => {
      expect(await callbackOutcome(query)).toBe(BLOCKED_CONNECTION_CODE);
      expect(stubbed(label)).not.toHaveBeenCalled();
      expect(takeBlockedConnections()).toEqual([`${label}(${host})`]);
    }
  );

  const lookupShapes: Array<[string, unknown[]]> = [
    ['no options', []],
    ['a family number', [4]],
    ['an options object', [{ all: true }]],
  ];

  it.each(lookupShapes)(
    'refuses a callback dns.lookup with %s and records it',
    async (_shape, options) => {
      const lookup = dns.lookup as unknown as (...args: unknown[]) => void;

      const outcome = await callbackOutcome((callback) =>
        lookup(BLOCKED_NAME, ...options, callback)
      );

      expect(outcome).toBe(BLOCKED_CONNECTION_CODE);
      expect(stubbed('dns.lookup')).not.toHaveBeenCalled();
      expect(takeBlockedConnections()).toEqual([`dns.lookup(${BLOCKED_NAME})`]);
    }
  );

  it.each([
    'localhost',
    'api.localhost',
    '127.0.0.1',
    '::1',
    DOCUMENTATION_ADDRESS,
    '',
  ])('passes a dns.promises.lookup of %j through', async (host) => {
    await expect(dns.promises.lookup(host, { all: true })).resolves.toBe(
      STUB_ADDRESS
    );
    expect(stubbed('dns.promises.lookup')).toHaveBeenCalledWith(host, {
      all: true,
    });
    expect(takeBlockedConnections()).toEqual([]);
  });

  it('passes a callback dns.lookup of localhost through', async () => {
    const outcome = await callbackOutcome((callback) =>
      dns.lookup('localhost', { all: false }, callback)
    );

    expect(outcome).toBe('answered');
    expect(stubbed('dns.lookup')).toHaveBeenCalledWith(
      'localhost',
      { all: false },
      expect.any(Function)
    );
    expect(takeBlockedConnections()).toEqual([]);
  });

  it('passes a lookupService of a loopback address through', async () => {
    await expect(dns.promises.lookupService('127.0.0.1', 443)).resolves.toBe(
      STUB_ADDRESS
    );
    expect(takeBlockedConnections()).toEqual([]);
  });

  it('refuses a reverse query of a loopback address, which skips the hosts file', async () => {
    await expect(dns.promises.reverse('127.0.0.1')).rejects.toMatchObject({
      code: BLOCKED_CONNECTION_CODE,
    });
    expect(stubbed('dns.promises.reverse')).not.toHaveBeenCalled();
    expect(takeBlockedConnections()).toEqual([
      'dns.promises.reverse(127.0.0.1)',
    ]);
  });

  it('passes a lookup of the database host of an integration run', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://user@db.internal:5432/n');

    await expect(dns.promises.lookup('db.internal')).resolves.toBe(
      STUB_ADDRESS
    );
    expect(takeBlockedConnections()).toEqual([]);
  });

  it('refuses a resolver query for the database host of an integration run', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://user@db.internal:5432/n');

    await expect(
      new dns.promises.Resolver().resolve4('db.internal')
    ).rejects.toMatchObject({ code: BLOCKED_CONNECTION_CODE });
    expect(stubbed('dns.promises.Resolver.resolve4')).not.toHaveBeenCalled();
    expect(takeBlockedConnections()).toEqual([
      'dns.promises.Resolver.resolve4(db.internal)',
    ]);
  });

  it('throws like Node when a refused callback query has no callback', () => {
    const resolve4 = dns.resolve4 as unknown as (host: string) => void;

    expect(() => resolve4(BLOCKED_NAME)).toThrow(
      expect.objectContaining({
        name: 'TypeError',
        code: 'ERR_INVALID_ARG_TYPE',
      })
    );
    expect(stubbed('dns.resolve4')).not.toHaveBeenCalled();
    expect(takeBlockedConnections()).toEqual([]);
  });

  it('keeps util.promisify(dns.lookup) resolving to an address and family', async () => {
    await expect(promisify(dns.lookup)('localhost')).resolves.toEqual({
      address: STUB_ADDRESS,
      family: 4,
    });
  });

  it('refuses util.promisify(dns.lookup) of a public name', async () => {
    await expect(promisify(dns.lookup)(BLOCKED_NAME)).rejects.toMatchObject({
      code: BLOCKED_CONNECTION_CODE,
    });
    expect(stubbed('dns.lookup')).not.toHaveBeenCalled();
    expect(takeBlockedConnections()).toEqual([`dns.lookup(${BLOCKED_NAME})`]);
  });

  it('refuses localhost with a trailing dot, which is not the loopback name', async () => {
    await expect(dns.promises.lookup('localhost.')).rejects.toMatchObject({
      code: BLOCKED_CONNECTION_CODE,
    });
    expect(takeBlockedConnections()).toEqual([
      'dns.promises.lookup(localhost.)',
    ]);
  });

  it('hands the guarded lookup to named imports of node:dns/promises', () => {
    expect(dnsPromisesNamespace.lookup).toBe(dns.promises.lookup);
  });

  it('fails the test that left a refused lookup behind', async () => {
    await expect(dns.promises.lookup(BLOCKED_NAME)).rejects.toMatchObject({
      code: BLOCKED_CONNECTION_CODE,
    });

    expect(() => failOnBlockedConnections()).toThrow(
      `dns.promises.lookup(${BLOCKED_NAME})`
    );
    expect(takeBlockedConnections()).toEqual([]);
  });
});
