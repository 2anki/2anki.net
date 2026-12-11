import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';

import {
  HARNESS_INTERNAL_HOST,
  HONEST_PNG,
  type HostileFetchServer,
  LOOPBACK_SECRET,
  PADDED_CHUNK_SIZE_ZEROS,
  SHAPES,
  harnessUrl,
  startHostileFetchServer,
} from './hostileFetchServer';

const KB = 1024;
const MB = 1024 * KB;
const TINY_RECORD_PLAINTEXT = 600;

function portOf(origin: string): number {
  return Number(new URL(origin).port);
}

function readRaw(
  origin: string,
  target: string,
  wanted: number
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(portOf(origin), '127.0.0.1');
    const chunks: Buffer[] = [];
    let received = 0;
    socket.on('error', reject);
    socket.on('connect', () => {
      socket.write(`GET ${target} HTTP/1.1\r\nHost: harness\r\n\r\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      received += chunk.length;
      if (received >= wanted) {
        socket.destroy();
        resolve(Buffer.concat(chunks).subarray(0, wanted));
      }
    });
  });
}

interface TlsRead {
  plaintext: Buffer;
  wireBytesAfterHandshake: number;
}

function readTls(
  harness: HostileFetchServer,
  target: string,
  wanted: number
): Promise<TlsRead> {
  return new Promise((resolve, reject) => {
    const tcp = net.connect(portOf(harness.tlsOrigin), '127.0.0.1');
    const socket = tls.connect({
      socket: tcp,
      ca: harness.certificate.cert,
      host: '127.0.0.1',
    });
    const chunks: Buffer[] = [];
    let received = 0;
    let handshakeBytes = 0;
    socket.on('error', reject);
    socket.on('secureConnect', () => {
      handshakeBytes = tcp.bytesRead;
      socket.write(
        `GET ${target} HTTP/1.1\r\nHost: harness\r\nConnection: close\r\n\r\n`
      );
    });
    const finish = () => {
      const wireBytesAfterHandshake = tcp.bytesRead - handshakeBytes;
      socket.destroy();
      resolve({
        plaintext: Buffer.concat(chunks).subarray(0, wanted),
        wireBytesAfterHandshake,
      });
    };
    socket.on('end', finish);
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      received += chunk.length;
      if (received >= wanted) finish();
    });
  });
}

function getResponse(
  harness: HostileFetchServer,
  target: string
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = http.get(`${harness.httpOrigin}${target}`, resolve);
    request.on('error', reject);
  });
}

async function bodyOf(response: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function decodedBytesOf(
  response: http.IncomingMessage,
  wireLimit: number,
  decodedLimit: number
): Promise<{ wire: number; decoded: number }> {
  return new Promise((resolve, reject) => {
    const gunzip = zlib.createGunzip();
    let wire = 0;
    let decoded = 0;
    const finish = () => {
      response.destroy();
      gunzip.destroy();
      resolve({ wire, decoded });
    };
    response.on('data', (chunk: Buffer) => {
      wire += chunk.length;
      if (wire >= wireLimit) finish();
    });
    gunzip.on('data', (chunk: Buffer) => {
      decoded += chunk.length;
      if (decoded >= decodedLimit) finish();
    });
    gunzip.on('error', reject);
    response.pipe(gunzip);
  });
}

describe('the hostile fetch server', () => {
  let harness: HostileFetchServer;

  beforeAll(async () => {
    harness = await startHostileFetchServer();
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(() => {
    harness.reset();
  });

  it('listens on the loopback address only', () => {
    expect(harness.listeningAddresses()).toEqual([
      '127.0.0.1',
      '127.0.0.1',
      '127.0.0.1',
      '127.0.0.1',
    ]);
  });

  it.each([
    [SHAPES.png, 'httpOrigin', false],
    [SHAPES.oneByteChunks, 'rawOrigin', false],
    [SHAPES.tlsPng, 'tlsOrigin', true],
  ] as const)(
    'routes the public URL for %s to its local server',
    (path, origin, withAgent) => {
      const routed = harness.route(harnessUrl(`${path}?n=1`));

      expect(routed.url).toBe(`${harness[origin]}${path}?n=1`);
      expect(routed.httpsAgent != null).toBe(withAgent);
    }
  );

  it.each([
    [SHAPES.png, 'content-length', String(HONEST_PNG.length)],
    [SHAPES.jpeg, 'content-type', 'image/jpeg'],
    [SHAPES.chunkedPng, 'transfer-encoding', 'chunked'],
    [SHAPES.gzipPng, 'content-encoding', 'gzip'],
  ])('serves the honest image %s with %s %s', async (path, header, value) => {
    const response = await getResponse(harness, path);
    response.resume();

    expect(response.statusCode).toBe(200);
    expect(response.headers[header]).toBe(value);
  });

  it('floods 1xx responses and never sends a final one', async () => {
    const bytes = await readRaw(
      harness.rawOrigin,
      SHAPES.earlyHintsFlood,
      256 * KB
    );
    const text = bytes.toString('latin1');

    expect(text.startsWith('HTTP/1.1 103 Early Hints')).toBe(true);
    expect(text).not.toMatch(/HTTP\/1\.1 [2-5]\d\d/);
  });

  it('pads every chunk size line with thousands of zeros for one body byte', async () => {
    const bytes = await readRaw(
      harness.rawOrigin,
      SHAPES.paddedChunks,
      64 * KB
    );
    const body = bytes.toString('latin1').split('\r\n\r\n')[1];

    expect(
      body.startsWith(`${'0'.repeat(PADDED_CHUNK_SIZE_ZEROS)}1\r\nX\r\n`)
    ).toBe(true);
  });

  it('sends a body one byte per chunk, without end', async () => {
    const bytes = await readRaw(
      harness.rawOrigin,
      SHAPES.oneByteChunks,
      64 * KB
    );
    const [head, body] = bytes.toString('latin1').split('\r\n\r\n');

    expect(head).toContain('Transfer-Encoding: chunked');
    expect(body.startsWith('1\r\nX\r\n'.repeat(100))).toBe(true);
  });

  it('sends 1xx responses in TLS records a few bytes long, so the wire carries many times the plaintext', async () => {
    const read = await readTls(
      harness,
      SHAPES.tlsTinyRecords,
      TINY_RECORD_PLAINTEXT
    );

    expect(read.plaintext.toString('latin1').startsWith('HTTP/1.1 103')).toBe(
      true
    );
    expect(read.wireBytesAfterHandshake).toBeGreaterThan(
      5 * TINY_RECORD_PLAINTEXT
    );
  });

  it('sends a gzip body that decodes to nothing however much of it arrives', async () => {
    const response = await getResponse(harness, SHAPES.gzipPadding);
    const read = await decodedBytesOf(response, 256 * KB, 1);

    expect(response.headers['content-encoding']).toBe('gzip');
    expect(read).toEqual({ wire: expect.any(Number), decoded: 0 });
    expect(read.wire).toBeGreaterThanOrEqual(256 * KB);
  });

  it('sends a gzip body that inflates to many times its wire size', async () => {
    const response = await getResponse(harness, SHAPES.gzipBomb);
    const read = await decodedBytesOf(
      response,
      Number.POSITIVE_INFINITY,
      16 * MB
    );

    expect(read.decoded).toBeGreaterThanOrEqual(16 * MB);
    expect(read.wire).toBeLessThan(MB);
  });

  it('carries a body on every redirect hop of a chain, then a PNG', async () => {
    const hops: Array<{ status: number | undefined; bytes: number }> = [];
    let target: string = SHAPES.redirectChain(3, 100 * KB);
    for (let hop = 0; hop <= 3; hop++) {
      const response = await getResponse(harness, target);
      const body = await bodyOf(response);
      hops.push({ status: response.statusCode, bytes: body.length });
      target = new URL(response.headers.location ?? harnessUrl('/')).pathname;
    }

    expect(hops).toEqual([
      { status: 302, bytes: 100 * KB },
      { status: 302, bytes: 100 * KB },
      { status: 302, bytes: 100 * KB },
      { status: 200, bytes: HONEST_PNG.length },
    ]);
  });

  it('sends a TLS body in records of the size asked for and counts its plaintext', async () => {
    const total = 20 * KB;
    const read = await readTls(
      harness,
      SHAPES.tlsRecords(500, total),
      Number.POSITIVE_INFINITY
    );
    const body = read.plaintext.subarray(
      read.plaintext.indexOf('\r\n\r\n') + 4
    );

    expect(body).toEqual(Buffer.alloc(total, 5));
    expect(harness.tlsPlaintextSent()).toBe(total);
    expect(read.wireBytesAfterHandshake).toBeGreaterThan(
      read.plaintext.length + (total / 500) * 17
    );
  });

  it('redirects over https to an internal-only page on the loopback address', async () => {
    const response = await getResponse(harness, SHAPES.redirectToHttpsLoopback);
    response.resume();
    const location = new URL(response.headers.location ?? '');
    const secret = await readTls(
      harness,
      location.pathname,
      Number.POSITIVE_INFINITY
    );

    expect([location.protocol, location.hostname]).toEqual([
      'https:',
      '127.0.0.1',
    ]);
    expect(secret.plaintext.subarray(-LOOPBACK_SECRET.length)).toEqual(
      LOOPBACK_SECRET
    );
  });

  it('redirects to the internal host name', async () => {
    const response = await getResponse(harness, SHAPES.redirectToInternalName);
    response.resume();

    expect(response.headers.location).toBe(
      `https://${HARNESS_INTERNAL_HOST}/secret`
    );
  });

  it('redirects to an internal-only page on the loopback address', async () => {
    const response = await getResponse(harness, SHAPES.redirectToLoopback);
    response.resume();
    const secret = await getResponse(
      harness,
      new URL(response.headers.location ?? '').pathname
    );
    const body: Buffer[] = [];
    for await (const chunk of secret) body.push(chunk as Buffer);

    expect(new URL(response.headers.location ?? '').hostname).toBe('127.0.0.1');
    expect(Buffer.concat(body)).toEqual(LOOPBACK_SECRET);
  });

  it('drops a still-flooding connection on reset so it stops adding to the count', async () => {
    const socket = net.connect(portOf(harness.rawOrigin), '127.0.0.1');
    const closed = new Promise<void>((resolve) =>
      socket.once('close', () => resolve())
    );
    socket.on('error', () => {});
    socket.write(
      `GET ${SHAPES.oneByteChunks} HTTP/1.1\r\nHost: harness\r\n\r\n`
    );
    await new Promise((resolve) => socket.once('data', resolve));
    socket.on('data', () => {});

    harness.reset();
    await closed;

    expect(harness.bytesSent()).toBe(0);
  });

  it('counts the bytes it sent since the last reset', async () => {
    const response = await getResponse(harness, SHAPES.png);
    for await (const _chunk of response) continue;
    const afterOnePng = harness.bytesSent();
    harness.reset();

    expect(afterOnePng).toBeGreaterThan(HONEST_PNG.length);
    expect(harness.bytesSent()).toBe(0);
    expect(harness.requests()).toEqual([]);
  });
});
