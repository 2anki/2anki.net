import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';

interface WsSocket {
  on(event: 'message', listener: (data: Buffer) => void): void;
  once(event: 'open', listener: () => void): void;
  send(data: string): void;
  close(): void;
}

interface WsModule {
  WebSocket: new (url: string) => WsSocket;
  WebSocketServer: new (options: { host: string; port: number }) => {
    address(): AddressInfo;
    on(event: 'connection', listener: (socket: WsSocket) => void): void;
    once(event: 'listening', listener: () => void): void;
    close(): void;
  };
}

function wsSeenBy(requireFrom: NodeJS.Require): WsModule {
  return requireFrom('ws') as WsModule;
}

const puppeteerCore = createRequire(
  createRequire(require.resolve('puppeteer')).resolve('puppeteer-core')
);
const googleGenai = createRequire(require.resolve('@google/genai'));

describe.each([
  { owner: 'puppeteer-core', requireFrom: puppeteerCore },
  { owner: '@google/genai', requireFrom: googleGenai },
])('the ws copy $owner loads', ({ requireFrom }) => {
  it('is at or past the patched 8.23.4', () => {
    const { version } = requireFrom('ws/package.json') as { version: string };
    const [major, minor, patch] = version.split('.').map(Number);

    expect(major).toBe(8);
    expect(minor * 1000 + patch).toBeGreaterThanOrEqual(23 * 1000 + 4);
  });

  it('carries a message both ways over a loopback socket', async () => {
    const { WebSocket, WebSocketServer } = wsSeenBy(requireFrom);
    const server = new WebSocketServer({ host: 'localhost', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    server.on('connection', (socket) => {
      socket.on('message', (data) => socket.send(`echo:${data.toString()}`));
    });

    const client = new WebSocket(`ws://localhost:${server.address().port}`);
    await new Promise<void>((resolve) => client.once('open', resolve));
    const reply = new Promise<string>((resolve) =>
      client.on('message', (data) => resolve(data.toString()))
    );
    client.send('ping');

    await expect(reply).resolves.toBe('echo:ping');
    client.close();
    server.close();
  });
});
