import { vi, type Mock, type Mocked } from 'vitest';
import axios from 'axios';
import dns from 'dns';

import renderIcon, { ICON_CHECK_MAX_BYTES } from './renderIcon';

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

const UPLOADED_ICON =
  'https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/icon.png';

describe('renderIcon with an icon over the size cap', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedLookup.mockResolvedValue([{ address: '52.92.0.10', family: 4 }]);
  });

  it('keeps an icon whose body exceeds the size cap', async () => {
    mockedAxios.get.mockRejectedValue(
      Object.assign(
        new Error(`maxContentLength size of ${ICON_CHECK_MAX_BYTES} exceeded`),
        { isAxiosError: true }
      )
    );

    await expect(renderIcon(UPLOADED_ICON)).resolves.toContain(
      `<img src="${UPLOADED_ICON}" width="32"/>`
    );
  });
});
