import { vi, type Mock, type Mocked } from 'vitest';
import axios, { type AxiosRequestConfig } from 'axios';
import dns from 'dns';

import renderIcon, {
  ICON_CHECK_DEADLINE_MS,
  ICON_CHECK_MAX_BYTES,
} from './renderIcon';

vi.mock('axios', async () => {
  const actual = await vi.importActual<typeof import('axios')>('axios');
  return {
    __esModule: true,
    default: { get: vi.fn(), isAxiosError: actual.isAxiosError },
  };
});

vi.mock('dns', () => ({
  __esModule: true,
  default: { promises: { lookup: vi.fn() } },
  promises: { lookup: vi.fn() },
}));

const mockedAxios = axios as Mocked<typeof axios>;
const mockedLookup = dns.promises.lookup as Mock;

const PUBLIC_ICON = 'https://icons.example.com/page.png';

const notFound = () =>
  Object.assign(new Error('Request failed with status code 404'), {
    isAxiosError: true,
    response: { status: 404, headers: {}, data: null },
  });

const pendingUntilAborted = (_url: string, config?: AxiosRequestConfig) =>
  new Promise<never>((_resolve, reject) => {
    config?.signal?.addEventListener?.('abort', () =>
      reject(new Error('canceled'))
    );
  });

describe('renderIcon', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    'https://[::ffff:127.0.0.1]/icon.png',
    'https://2130706433/icon.png',
    'https://169.254.169.254/latest/meta-data',
    'http://icons.example.com/page.png',
  ])('opens no connection for the icon URL %s', async (icon) => {
    await renderIcon(icon);

    expect(mockedAxios.get).not.toHaveBeenCalled();
  });

  it('renders a public icon that answers, with the fetch capped in size', async () => {
    mockedAxios.get.mockResolvedValue({ status: 200, data: Buffer.alloc(1) });

    await expect(renderIcon(PUBLIC_ICON)).resolves.toContain(
      `<img src="${PUBLIC_ICON}" width="32"/>`
    );
    expect(mockedAxios.get).toHaveBeenCalledWith(
      PUBLIC_ICON,
      expect.objectContaining({
        maxContentLength: ICON_CHECK_MAX_BYTES,
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('drops a public icon that answers 404', async () => {
    mockedAxios.get.mockRejectedValue(notFound());

    await expect(renderIcon(PUBLIC_ICON)).resolves.toBeNull();
  });

  it('stops waiting on an icon host that never answers', async () => {
    vi.useFakeTimers();
    mockedAxios.get.mockImplementation(pendingUntilAborted);

    const rendered = renderIcon(PUBLIC_ICON);
    await vi.advanceTimersByTimeAsync(ICON_CHECK_DEADLINE_MS);

    await expect(rendered).resolves.toContain(
      `<img src="${PUBLIC_ICON}" width="32"/>`
    );
    const config = mockedAxios.get.mock.calls[0][1];
    expect(config?.signal?.aborted).toBe(true);
  });
});
