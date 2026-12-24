import { vi, type Mock, type Mocked } from 'vitest';
import axios, { type AxiosRequestConfig } from 'axios';
import dns from 'dns';

import { makeInstrumentedAxios } from './instrumentedAxios';
import { ObservabilitySink } from './ObservabilitySink';
import { IObservabilityRepository } from '../../data_layer/ObservabilityRepository';

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return {
    __esModule: true,
    default: {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      isAxiosError: actual.isAxiosError,
    },
  };
});

vi.mock('dns', () => ({
  __esModule: true,
  default: { promises: { lookup: vi.fn() } },
  promises: { lookup: vi.fn() },
}));

const mockedAxios = axios as Mocked<typeof axios>;
const mockedLookup = dns.promises.lookup as Mock;

const noopRepo = {
  insertRequestLogs: async () => undefined,
  insertOutboundCallLogs: async () => undefined,
} as unknown as IObservabilityRepository;

const proxyEnvNames = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
];

describe('instrumentedAxios with no proxy env set', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedLookup.mockImplementation(async () => [
      { address: '13.224.0.1', family: 4 },
    ]);
    for (const name of proxyEnvNames) {
      vi.stubEnv(name, undefined);
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('still sends the request direct with the pinned lookup', async () => {
    const client = makeInstrumentedAxios(new ObservabilitySink(noopRepo));
    mockedAxios.get.mockResolvedValueOnce({ status: 200, data: 'ok' });

    const result = await client.get(
      'notion',
      'https://api.notion.com/v1/pages/abc'
    );

    expect(result).toEqual({ status: 200, data: 'ok' });
    const config = mockedAxios.get.mock.calls[0][1] as AxiosRequestConfig & {
      lookup?: unknown;
    };
    expect(config.proxy).toBe(false);
    expect(config.lookup).toEqual(expect.any(Function));
  });
});
