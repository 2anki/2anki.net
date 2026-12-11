import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AxiosRequestConfig, AxiosResponse, AxiosStatic } from 'axios';

export const HARNESS_HOST = 'images.example.test';
export const HARNESS_INTERNAL_HOST = 'internal.example.test';
export const HARNESS_PUBLIC_ADDRESS = '93.184.216.34';

const KB = 1024;
const MB = 1024 * KB;

export const HONEST_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYzLjI0LjEwMAD/2wBDAAgUFBcUFxsbGxsbGyAeICEhISAgICAhISEkJCQqKiokJCQhISQkKCgqKi4vLisrKisvLzIyMjw8OTlGRkhWVmf/xABMAAEBAAAAAAAAAAAAAAAAAAAABQEBAQAAAAAAAAAAAAAAAAAABgcQAQAAAAAAAAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAIAAgDASIAAhEAAxEA/9oADAMBAAIRAxEAPwCKAoQm/9k=',
  'base64'
);

function pngChunk(type: string, data: Buffer): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(typeAndData));
  return Buffer.concat([length, typeAndData, crc]);
}

function makePng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    for (let x = 0; x < width; x++) {
      const pixel = rowStart + 1 + x * 3;
      rows.set([(x * 37) % 256, (y * 53) % 256, ((x ^ y) * 11) % 256], pixel);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export const HONEST_PNG = makePng(96, 96);

export const LOOPBACK_SECRET = Buffer.from('internal-only response');

export const SHAPES = {
  png: '/png',
  jpeg: '/jpeg',
  chunkedPng: '/png/chunked',
  gzipPng: '/png/gzip',
  tlsPng: '/tls/png',
  status: (code: number) => `/status/${code}`,
  endless: '/endless',
  oversize: (bytes: number) => `/oversize/${bytes}`,
  gzipBomb: '/gzip-bomb',
  gzipPadding: '/gzip-padding',
  redirectChain: (hops: number, bodyBytesPerHop = 0) =>
    `/redirect/0/${hops}/${bodyBytesPerHop}`,
  redirectLoop: '/redirect-loop',
  redirectToLoopback: '/redirect-to-loopback',
  redirectToHttpsLoopback: '/redirect-to-https-loopback',
  redirectToInternalName: '/redirect-to-internal-name',
  oneByteChunks: '/raw/one-byte-chunks',
  paddedChunks: '/raw/padded-chunks',
  earlyHintsFlood: '/raw/early-hints',
  tlsTinyRecords: '/tls/tiny-records',
  tlsRecords: (recordBytes: number, totalBytes: number) =>
    `/tls/records/${recordBytes}/${totalBytes}`,
} as const;

export type ShapeName = keyof typeof SHAPES;

export interface ShapeNote {
  sends: string;
  boundedOnMain: boolean;
}

export const SHAPE_NOTES: Record<ShapeName, ShapeNote> = {
  png: { sends: 'a PNG with a content length', boundedOnMain: true },
  jpeg: { sends: 'a JPEG with a content length', boundedOnMain: true },
  chunkedPng: {
    sends: 'a PNG in 1,500-byte chunks with no content length',
    boundedOnMain: true,
  },
  gzipPng: { sends: 'a gzip-encoded PNG', boundedOnMain: true },
  tlsPng: { sends: 'a PNG over TLS', boundedOnMain: true },
  status: {
    sends: 'the given status with a short text body',
    boundedOnMain: true,
  },
  endless: {
    sends: 'a body of 64 KiB chunks that never ends',
    boundedOnMain: true,
  },
  oversize: {
    sends: 'a body of the given size, announced in its content length',
    boundedOnMain: true,
  },
  gzipBomb: {
    sends: '32 gzip members that each inflate to 16 MiB of zeros',
    boundedOnMain: true,
  },
  gzipPadding: {
    sends:
      'a gzip body of empty stored blocks, without end, that decodes to nothing',
    boundedOnMain: false,
  },
  redirectChain: {
    sends:
      'the given number of 302 hops, each with the given body size, then a PNG; main caps each hop, not the chain total',
    boundedOnMain: false,
  },
  redirectLoop: { sends: 'a 302 back to itself, forever', boundedOnMain: true },
  redirectToLoopback: {
    sends: 'a 302 to an internal-only page at http://127.0.0.1',
    boundedOnMain: true,
  },
  redirectToHttpsLoopback: {
    sends: 'a 302 to an internal-only page at https://127.0.0.1',
    boundedOnMain: true,
  },
  redirectToInternalName: {
    sends: `a 302 to an internal-only page at https://${HARNESS_INTERNAL_HOST}, a name the test resolves to 127.0.0.1`,
    boundedOnMain: true,
  },
  oneByteChunks: {
    sends:
      'a chunked body one byte per chunk, without end; main caps its bytes, not its chunk count',
    boundedOnMain: false,
  },
  paddedChunks: {
    sends:
      'chunk size lines padded with 8,000 zeros for one body byte each, without end',
    boundedOnMain: false,
  },
  earlyHintsFlood: {
    sends: '103 Early Hints responses without end and never a final response',
    boundedOnMain: false,
  },
  tlsTinyRecords: {
    sends: '103 Early Hints responses in 2-byte TLS records, without end',
    boundedOnMain: false,
  },
  tlsRecords: {
    sends: 'a body of the given size in TLS records of the given size',
    boundedOnMain: true,
  },
};

export const harnessUrl = (pathAndQuery: string): string =>
  `https://${HARNESS_HOST}${pathAndQuery}`;

const BODY_CHUNK = Buffer.alloc(64 * KB, 7);
const GZIP_HEADER = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 3]);
const GZIP_OF_16_MB_OF_ZEROS = zlib.gzipSync(Buffer.alloc(16 * MB));
const GZIP_BOMB_REPEATS = 32;
const EMPTY_STORED_DEFLATE_BLOCKS = emptyStoredDeflateBlocks();
const CHUNKED_HEAD = Buffer.from(
  'HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nTransfer-Encoding: chunked\r\n\r\n'
);
export const PADDED_CHUNK_SIZE_ZEROS = 8000;
const PADDED_CHUNKS = Buffer.from(
  `${'0'.repeat(PADDED_CHUNK_SIZE_ZEROS)}1\r\nX\r\n`.repeat(8)
);
const ONE_BYTE_CHUNKS = Buffer.from('1\r\nX\r\n'.repeat(10_000));
const EARLY_HINTS = Buffer.from(
  'HTTP/1.1 103 Early Hints\r\nLink: </style.css>; rel=preload\r\n\r\n'.repeat(
    1000
  )
);
const EARLY_HINTS_LINE = Buffer.from('HTTP/1.1 103 Early Hints\r\n\r\n');
const TINY_RECORD_BYTES = 2;
const MAX_REDIRECT_HOPS_SERVED = 64;

function emptyStoredDeflateBlocks(): Buffer {
  const blocks = Buffer.alloc(64 * KB - 1);
  for (let at = 0; at + 5 <= blocks.length; at += 5) {
    blocks.set([0, 0, 0, 0xff, 0xff], at);
  }
  return blocks;
}

function pumpBody(
  response: http.ServerResponse,
  total: number,
  chunk: Buffer,
  done: () => void
): void {
  let sent = 0;
  const write = () => {
    while (sent < total && !response.destroyed && response.writable) {
      const size = Math.min(chunk.length, total - sent);
      sent += size;
      if (!response.write(chunk.subarray(0, size))) {
        response.once('drain', write);
        return;
      }
    }
    if (sent >= total) done();
  };
  write();
}

function floodSocket(socket: net.Socket, unit: Buffer): void {
  const write = () => {
    while (!socket.destroyed && socket.writable) {
      if (!socket.write(unit)) {
        socket.once('drain', write);
        return;
      }
    }
  };
  write();
}

type RecordWriter = {
  destroyed: boolean;
  writable: boolean;
  write(piece: Buffer, callback: (error?: Error | null) => void): boolean;
};

function writeInRecords(
  writer: RecordWriter,
  source: (offset: number) => Buffer | null,
  onPlaintext: (bytes: number) => void,
  done: () => void
): void {
  let offset = 0;
  const writeOneRecord = (error?: Error | null) => {
    if (error != null || writer.destroyed || !writer.writable) return;
    const piece = source(offset);
    if (piece == null) {
      done();
      return;
    }
    offset += piece.length;
    onPlaintext(piece.length);
    writer.write(piece, writeOneRecord);
  };
  writeOneRecord();
}

export interface HarnessCertificate {
  key: Buffer;
  cert: Buffer;
}

export function makeHarnessCertificate(): HarnessCertificate {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hostile-fetch-tls-'));
  const keyPath = path.join(folder, 'key.pem');
  const certPath = path.join(folder, 'cert.pem');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:prime256v1',
        '-nodes',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '1',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1',
      ],
      { stdio: 'ignore' }
    );
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

export interface RoutedRequest {
  url: string;
  httpsAgent?: https.Agent;
}

export interface HostileFetchServer {
  readonly certificate: HarnessCertificate;
  readonly httpsAgent: https.Agent;
  readonly httpOrigin: string;
  readonly rawOrigin: string;
  readonly tlsOrigin: string;
  route(url: string): RoutedRequest;
  listeningAddresses(): string[];
  requests(): string[];
  bytesSent(): number;
  tlsPlaintextSent(): number;
  reset(): void;
  close(): Promise<void>;
}

function listenOnLoopback(server: net.Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(String((server.address() as AddressInfo).port));
    });
  });
}

function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

class SentBytes {
  private readonly sockets = new Set<net.Socket>();

  private readonly baseline = new Map<net.Socket, number>();

  private closedTotal = 0;

  track(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => {
      if (!this.sockets.has(socket)) return;
      this.closedTotal += this.sinceReset(socket);
      this.sockets.delete(socket);
      this.baseline.delete(socket);
    });
  }

  private sinceReset(socket: net.Socket): number {
    return socket.bytesWritten - (this.baseline.get(socket) ?? 0);
  }

  total(): number {
    let open = 0;
    for (const socket of this.sockets) open += this.sinceReset(socket);
    return this.closedTotal + open;
  }

  reset(): void {
    this.closedTotal = 0;
    this.destroyAll();
  }

  destroyAll(): void {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    this.baseline.clear();
  }
}

export async function startHostileFetchServer(): Promise<HostileFetchServer> {
  const certificate = makeHarnessCertificate();
  const httpsAgent = new https.Agent({ ca: certificate.cert });
  const seen: string[] = [];
  const sent = new SentBytes();
  const plaintext = { bytes: 0 };
  const ports = { http: '', tls: '' };

  const record = (target: string | undefined) => {
    seen.push(target ?? '');
  };

  const redirectHop = (
    response: http.ServerResponse,
    [hopText, hopsText, bodyText]: string[]
  ) => {
    const hop = Number(hopText);
    const hops = Math.min(Number(hopsText), MAX_REDIRECT_HOPS_SERVED);
    const bodyBytes = Number(bodyText);
    if (hop < hops) {
      response.writeHead(302, {
        location: harnessUrl(`/redirect/${hop + 1}/${hops}/${bodyBytes}`),
        'content-length': bodyBytes,
      });
      pumpBody(response, bodyBytes, BODY_CHUNK, () => response.end());
      return;
    }
    response.writeHead(200, {
      'content-type': 'image/png',
      'content-length': HONEST_PNG.length,
    });
    response.end(HONEST_PNG);
  };

  const httpServer = http.createServer((request, response) => {
    record(request.url);
    const [route, ...rest] = (request.url ?? '/')
      .split('?')[0]
      .split('/')
      .slice(1);
    const sub = rest.join('/');
    switch (`${route}/${sub}`) {
      case 'png/':
        response.writeHead(200, {
          'content-type': 'image/png',
          'content-length': HONEST_PNG.length,
        });
        response.end(HONEST_PNG);
        return;
      case 'jpeg/':
        response.writeHead(200, {
          'content-type': 'image/jpeg',
          'content-length': HONEST_JPEG.length,
        });
        response.end(HONEST_JPEG);
        return;
      case 'png/chunked':
        response.writeHead(200, { 'content-type': 'image/png' });
        for (let at = 0; at < HONEST_PNG.length; at += 1500) {
          response.write(HONEST_PNG.subarray(at, at + 1500));
        }
        response.end();
        return;
      case 'png/gzip': {
        const encoded = zlib.gzipSync(HONEST_PNG);
        response.writeHead(200, {
          'content-type': 'image/png',
          'content-encoding': 'gzip',
          'content-length': encoded.length,
        });
        response.end(encoded);
        return;
      }
      case 'secret/':
        response.writeHead(200, {
          'content-type': 'text/plain',
          'content-length': LOOPBACK_SECRET.length,
        });
        response.end(LOOPBACK_SECRET);
        return;
      case 'endless/':
        response.writeHead(200, { 'content-type': 'image/png' });
        pumpBody(response, Number.POSITIVE_INFINITY, BODY_CHUNK, () => {});
        return;
      case 'gzip-bomb/':
        response.writeHead(200, {
          'content-type': 'image/png',
          'content-encoding': 'gzip',
        });
        pumpBody(
          response,
          GZIP_OF_16_MB_OF_ZEROS.length * GZIP_BOMB_REPEATS,
          GZIP_OF_16_MB_OF_ZEROS,
          () => response.end()
        );
        return;
      case 'gzip-padding/':
        response.writeHead(200, {
          'content-type': 'image/png',
          'content-encoding': 'gzip',
        });
        response.write(GZIP_HEADER);
        pumpBody(
          response,
          Number.POSITIVE_INFINITY,
          EMPTY_STORED_DEFLATE_BLOCKS,
          () => {}
        );
        return;
      case 'redirect-loop/':
        response.writeHead(302, { location: harnessUrl(SHAPES.redirectLoop) });
        response.end();
        return;
      case 'redirect-to-loopback/':
        response.writeHead(302, {
          location: `http://127.0.0.1:${ports.http}/secret`,
        });
        response.end();
        return;
      case 'redirect-to-https-loopback/':
        response.writeHead(302, {
          location: `https://127.0.0.1:${ports.tls}/tls/secret`,
        });
        response.end();
        return;
      case 'redirect-to-internal-name/':
        response.writeHead(302, {
          location: `https://${HARNESS_INTERNAL_HOST}/secret`,
        });
        response.end();
        return;
      default:
        break;
    }
    if (route === 'status') {
      response.writeHead(Number(sub), { 'content-type': 'text/plain' });
      response.end('not here');
      return;
    }
    if (route === 'oversize') {
      const total = Number(sub);
      response.writeHead(200, {
        'content-type': 'image/png',
        'content-length': total,
      });
      pumpBody(response, total, BODY_CHUNK, () => response.end());
      return;
    }
    if (route === 'redirect') {
      redirectHop(response, rest);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  httpServer.on('connection', (socket) => sent.track(socket));

  const rawServer = net.createServer((socket) => {
    sent.track(socket);
    socket.once('data', (request) => {
      const target = request.toString('latin1').split(' ')[1] ?? '';
      record(target);
      if (target.startsWith(SHAPES.earlyHintsFlood)) {
        floodSocket(socket, EARLY_HINTS);
        return;
      }
      socket.write(CHUNKED_HEAD);
      floodSocket(
        socket,
        target.startsWith(SHAPES.paddedChunks) ? PADDED_CHUNKS : ONE_BYTE_CHUNKS
      );
    });
  });

  const tlsServer = https.createServer(certificate, (request, response) => {
    record(request.url);
    const [, , kind, recordText, totalText] = (request.url ?? '').split('/');
    if (kind === 'secret') {
      response.writeHead(200, {
        'content-type': 'text/plain',
        'content-length': LOOPBACK_SECRET.length,
      });
      response.end(LOOPBACK_SECRET);
      return;
    }
    if (kind === 'tiny-records') {
      request.socket.on('error', () => {});
      request.socket.once('end', () => request.socket.destroy());
      writeInRecords(
        request.socket,
        (offset) => {
          const at = offset % EARLY_HINTS_LINE.length;
          return EARLY_HINTS_LINE.subarray(at, at + TINY_RECORD_BYTES);
        },
        (bytes) => {
          plaintext.bytes += bytes;
        },
        () => {}
      );
      return;
    }
    if (kind === 'records') {
      const recordBytes = Number(recordText);
      const total = Number(totalText);
      const piece = Buffer.alloc(recordBytes, 5);
      response.writeHead(200, {
        'content-type': 'image/png',
        'content-length': total,
      });
      request.socket.setNoDelay(true);
      writeInRecords(
        response,
        (offset) =>
          offset >= total
            ? null
            : piece.subarray(0, Math.min(recordBytes, total - offset)),
        (bytes) => {
          plaintext.bytes += bytes;
        },
        () => response.end()
      );
      return;
    }
    response.writeHead(200, {
      'content-type': 'image/png',
      'content-length': HONEST_PNG.length,
    });
    plaintext.bytes += HONEST_PNG.length;
    response.end(HONEST_PNG);
  });

  tlsServer.on('connection', (socket: net.Socket) => socket.setNoDelay(true));
  const tlsPort = await listenOnLoopback(tlsServer);
  const tlsProxy = net.createServer((client) => {
    sent.track(client);
    const upstream = net.connect(Number(tlsPort), '127.0.0.1');
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.pipe(upstream);
    upstream.pipe(client);
  });

  ports.http = await listenOnLoopback(httpServer);
  const rawPort = await listenOnLoopback(rawServer);
  const proxyPort = await listenOnLoopback(tlsProxy);
  ports.tls = proxyPort;

  const httpOrigin = `http://127.0.0.1:${ports.http}`;
  const rawOrigin = `http://127.0.0.1:${rawPort}`;
  const tlsOrigin = `https://127.0.0.1:${proxyPort}`;

  return {
    certificate,
    httpsAgent,
    httpOrigin,
    rawOrigin,
    tlsOrigin,
    listeningAddresses: () =>
      [httpServer, rawServer, tlsServer, tlsProxy].map(
        (listening) => (listening.address() as AddressInfo).address
      ),
    route(url) {
      const parsed = new URL(url);
      const target = `${parsed.pathname}${parsed.search}`;
      if (parsed.pathname.startsWith('/raw/')) {
        return { url: `${rawOrigin}${target}` };
      }
      if (parsed.pathname.startsWith('/tls/')) {
        return { url: `${tlsOrigin}${target}`, httpsAgent };
      }
      return { url: `${httpOrigin}${target}` };
    },
    requests: () => [...seen],
    bytesSent: () => sent.total(),
    tlsPlaintextSent: () => plaintext.bytes,
    reset() {
      seen.length = 0;
      plaintext.bytes = 0;
      sent.reset();
    },
    async close() {
      sent.destroyAll();
      httpServer.closeAllConnections();
      tlsServer.closeAllConnections();
      httpsAgent.destroy();
      await Promise.all([
        closeServer(httpServer),
        closeServer(rawServer),
        closeServer(tlsProxy),
      ]);
      await closeServer(tlsServer);
    },
  };
}

export function getThroughHarness(
  realAxios: AxiosStatic,
  harness: () => HostileFetchServer
) {
  return <T>(
    url: string,
    config: AxiosRequestConfig = {}
  ): Promise<AxiosResponse<T>> => {
    const routed = harness().route(url);
    return realAxios.get<T>(routed.url, {
      ...config,
      lookup: undefined,
      httpsAgent: config.httpsAgent ?? routed.httpsAgent,
    });
  };
}
