import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { vi } from 'vitest';

import { describeConversionPool } from '../lib/conversionPool';
import VersionRouter from './VersionRouter';

vi.mock('../lib/conversionPool', () => ({ describeConversionPool: vi.fn() }));

const PATH = '/api/version/uploads-in-progress';
const run = { taskId: 1, pid: 42, runMs: 1000 };

type Pool = NonNullable<ReturnType<typeof describeConversionPool>>;

function poolWith(state: Partial<Pool>) {
  vi.mocked(describeConversionPool).mockReturnValue({
    queueSize: 0,
    threads: 0,
    utilization: 0,
    children: 0,
    childrenRssMb: 0,
    busyBackground: 0,
    busyChatDocx: 0,
    queuedInteractive: 0,
    oldestInteractiveWaitMs: 0,
    uploadRuns: [],
    backgroundRuns: [],
    ...state,
  });
}

describe('GET /api/version/uploads-in-progress', () => {
  let server: Server;

  beforeAll(async () => {
    server = express().use(VersionRouter()).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
  });

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const get = async (headers: Record<string, string> = {}) => {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${PATH}`, {
      headers,
    });
    return { status: response.status, body: await response.json() };
  };

  it('counts running and queued uploads, not background conversions', async () => {
    poolWith({
      uploadRuns: [run, run],
      queuedInteractive: 1,
      backgroundRuns: [run],
    });

    const response = await get();

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ uploadsInProgress: 3 });
  });

  it('answers 0 before the first conversion has started the pool', async () => {
    vi.mocked(describeConversionPool).mockReturnValue(null);

    const response = await get();

    expect(response.body).toEqual({ uploadsInProgress: 0 });
  });

  it('answers 404 to a request that came through Apache', async () => {
    poolWith({ uploadRuns: [run] });

    const response = await get({ 'X-Forwarded-For': '203.0.113.9' });

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ message: 'Not found' });
  });
});
