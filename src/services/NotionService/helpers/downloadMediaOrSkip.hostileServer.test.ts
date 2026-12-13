import { vi, type Mock } from 'vitest';
import dns from 'dns';

import { downloadMediaOrSkip } from './downloadMediaOrSkip';
import { RemoteMediaTooLargeError } from './RemoteMediaTooLargeError';
import {
  HARNESS_INTERNAL_HOST,
  HARNESS_PUBLIC_ADDRESS,
  HONEST_JPEG,
  HONEST_PNG,
  type HostileFetchServer,
  SHAPES,
  harnessUrl,
  startHostileFetchServer,
} from '../../../test/hostileFetchServer';

const harness = vi.hoisted(() => ({
  current: null as HostileFetchServer | null,
}));

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  const { getThroughHarness } =
    await import('../../../test/hostileFetchServer');
  const real = (actual as unknown as { default: typeof actual }).default;
  return {
    __esModule: true,
    AxiosError: actual.AxiosError,
    default: {
      isAxiosError: actual.isAxiosError,
      get: getThroughHarness(real, () => {
        if (harness.current == null) throw new Error('harness not started');
        return harness.current;
      }),
    },
  };
});

vi.mock('dns', () => ({
  __esModule: true,
  default: { promises: { lookup: vi.fn() } },
  promises: { lookup: vi.fn() },
}));

const mockedLookup = dns.promises.lookup as Mock;

const KB = 1024;
const MB = 1024 * KB;
const CAP = 64 * KB;

function server(): HostileFetchServer {
  if (harness.current == null) throw new Error('harness not started');
  return harness.current;
}

describe('downloadMediaOrSkip against the hostile fetch server', () => {
  beforeAll(async () => {
    harness.current = await startHostileFetchServer();
  });

  afterAll(async () => {
    await harness.current?.close();
    harness.current = null;
  });

  beforeEach(() => {
    server().reset();
    mockedLookup.mockImplementation(async (hostname: string) => [
      {
        address:
          hostname === HARNESS_INTERNAL_HOST
            ? '127.0.0.1'
            : HARNESS_PUBLIC_ADDRESS,
        family: 4,
      },
    ]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('honest images', () => {
    it.each([
      ['a PNG with a content length', SHAPES.png, HONEST_PNG],
      ['a JPEG with a content length', SHAPES.jpeg, HONEST_JPEG],
      ['a PNG sent in chunks', SHAPES.chunkedPng, HONEST_PNG],
      ['a gzip-encoded PNG', SHAPES.gzipPng, HONEST_PNG],
      ['a PNG over TLS', SHAPES.tlsPng, HONEST_PNG],
    ])(
      'returns %s byte for byte under the cap',
      async (_shape, path, bytes) => {
        await expect(
          downloadMediaOrSkip(harnessUrl(path), CAP)
        ).resolves.toEqual(bytes);
      }
    );

    it('returns a PNG when the caller sets no cap', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.png))
      ).resolves.toEqual(HONEST_PNG);
    });

    it('returns an image sent in 500-byte TLS records', async () => {
      const bytes = await downloadMediaOrSkip(
        harnessUrl(SHAPES.tlsRecords(500, 20 * KB)),
        CAP
      );

      expect(bytes).toEqual(Buffer.alloc(20 * KB, 5));
    });

    it('follows a chain of three redirects to the image, asking each hop once', async () => {
      const bytes = await downloadMediaOrSkip(
        harnessUrl(SHAPES.redirectChain(3)),
        CAP
      );

      expect(bytes).toEqual(HONEST_PNG);
      expect(server().requests()).toEqual([
        '/redirect/0/3/0',
        '/redirect/1/3/0',
        '/redirect/2/3/0',
        '/redirect/3/3/0',
      ]);
    });

    it.each([403, 404])('skips a link that answers %i', async (status) => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.status(status)), CAP)
      ).resolves.toBeNull();
    });
  });

  describe("attacks main's fetch path already bounds", () => {
    it('reports a body that never ends as too large once it passes the cap', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.endless), CAP)
      ).rejects.toBeInstanceOf(RemoteMediaTooLargeError);
    });

    it('reports a body whose content length announces more than the cap as too large', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.oversize(4 * MB)), CAP)
      ).rejects.toBeInstanceOf(RemoteMediaTooLargeError);
    });

    it('reports a gzip body that inflates past the cap as too large', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.gzipBomb), CAP)
      ).rejects.toBeInstanceOf(RemoteMediaTooLargeError);
    });

    it('reports an endless body sent one byte per chunk as too large once it passes the cap', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.oneByteChunks), 4 * KB)
      ).rejects.toBeInstanceOf(RemoteMediaTooLargeError);
    });

    it('reports a body sent in 500-byte TLS records as too large once it passes the cap', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.tlsRecords(500, 4 * MB)), CAP)
      ).rejects.toBeInstanceOf(RemoteMediaTooLargeError);
    });

    it('gives up on a redirect chain after five redirects', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.redirectChain(10)), CAP)
      ).rejects.toThrow(/too many redirects/);
      expect(server().requests()).toHaveLength(6);
    });

    it('gives up on a redirect loop after five redirects', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.redirectLoop), CAP)
      ).rejects.toThrow(/too many redirects/);
      expect(server().requests()).toEqual(
        Array<string>(6).fill(SHAPES.redirectLoop)
      );
    });

    it('refuses a redirect to a plain-http URL before it is fetched', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.redirectToLoopback), CAP)
      ).rejects.toThrow(/only https URLs are allowed/);
      expect(server().requests()).toEqual([SHAPES.redirectToLoopback]);
    });

    it('refuses an https redirect to the loopback address before it is fetched', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.redirectToHttpsLoopback), CAP)
      ).rejects.toThrow(/private\/loopback address/);
      expect(server().requests()).toEqual([SHAPES.redirectToHttpsLoopback]);
    });

    it('refuses a redirect to a name that resolves to the loopback address', async () => {
      await expect(
        downloadMediaOrSkip(harnessUrl(SHAPES.redirectToInternalName), CAP)
      ).rejects.toThrow(/resolved IP 127\.0\.0\.1 .* is private\/loopback/);
      expect(server().requests()).toEqual([SHAPES.redirectToInternalName]);
    });
  });
});
