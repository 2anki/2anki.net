import {
  onTestFinished,
  vi,
  type Mock,
  type Mocked,
  type MockedClass,
} from 'vitest';
import axios, { type AxiosRequestConfig } from 'axios';
import dns from 'dns';

import {
  ImportNotionImagesUseCase,
  NOTION_IMAGE_FETCH_DEADLINE_MS,
} from './ImportNotionImagesUseCase';
import { DeadlineExceededError } from '../../services/NotionService/blocks/media/BlockBookmark/hooks/withDeadline';
import NotionAPIWrapper from '../../services/NotionService/NotionAPIWrapper';
import type StorageHandler from '../../lib/storage/StorageHandler';

vi.mock('../../services/NotionService/NotionAPIWrapper');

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

const MockNotionAPIWrapper = NotionAPIWrapper as MockedClass<
  typeof NotionAPIWrapper
>;
const mockedAxios = axios as Mocked<typeof axios>;
const mockedLookup = dns.promises.lookup as Mock;

const BLOCK_ID = '12345678-1234-1234-1234-123456789012';
const IMAGE_URL = 'https://slow-images.example.com/img.png';

const pendingUntilAborted = (_url: string, config?: AxiosRequestConfig) =>
  new Promise<never>((_resolve, reject) => {
    config?.signal?.addEventListener?.('abort', () =>
      reject(new Error('canceled'))
    );
  });

const imageBlock = {
  object: 'block',
  id: BLOCK_ID,
  type: 'image',
  image: { type: 'file', file: { url: IMAGE_URL }, caption: [] },
  parent: { type: 'page_id', page_id: 'parent' },
  created_time: '',
  last_edited_time: '',
  created_by: { object: 'user', id: '' },
  last_edited_by: { object: 'user', id: '' },
  has_children: false,
  archived: false,
  in_trash: false,
};

describe('ImportNotionImagesUseCase image deadline', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockedLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    MockNotionAPIWrapper.mockImplementation(function () {
      return {
        getBlock: vi.fn().mockResolvedValue(imageBlock),
      } as unknown as NotionAPIWrapper;
    });
  });

  it('aborts the request to an image host that never answers', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mockedAxios.get.mockImplementation(pendingUntilAborted);
    const uploadFile = vi.fn();
    const storage = { uploadFile } as unknown as Mocked<StorageHandler>;
    const useCase = new ImportNotionImagesUseCase(storage);

    const outcome = useCase.execute([BLOCK_ID], '7', 'secret_abc');
    const settled = expect(outcome).rejects.toBeInstanceOf(
      DeadlineExceededError
    );
    await vi.advanceTimersByTimeAsync(NOTION_IMAGE_FETCH_DEADLINE_MS);

    await settled;
    const config = mockedAxios.get.mock.calls[0][1];
    expect(config?.signal?.aborted).toBe(true);
    expect(uploadFile).not.toHaveBeenCalled();
  });
});
