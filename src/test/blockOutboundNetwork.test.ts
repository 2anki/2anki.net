import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';

import {
  BLOCKED_CONNECTION_CODE,
  isAllowedHost,
  takeBlockedConnections,
} from './blockOutboundNetwork';

const DOCUMENTATION_ADDRESS = '203.0.113.7';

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
