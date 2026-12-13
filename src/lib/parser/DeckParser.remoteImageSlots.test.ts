import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';
import getUniqueFileName from '../misc/getUniqueFileName';
import {
  MAX_REMOTE_IMAGE_BYTES,
  MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT,
  REMOTE_IMAGE_IDLE_TIMEOUT_MS,
  createRemoteImageDownloader,
} from '../../services/NotionService/helpers/downloadRemoteImage';

const fetchMock = vi.hoisted(() =>
  vi.fn<
    (
      url: string,
      limits: { maxBytes: number; deadlineMs: number; idleTimeoutMs?: number }
    ) => Promise<Buffer | null>
  >()
);

vi.mock(
  '../../services/NotionService/helpers/downloadMediaOrSkip',
  async () => {
    const actual = await vi.importActual<
      typeof import('../../services/NotionService/helpers/downloadMediaOrSkip')
    >('../../services/NotionService/helpers/downloadMediaOrSkip');
    return {
      __esModule: true,
      isRemoteFetchTimeout: actual.isRemoteFetchTimeout,
      downloadMediaOrSkip: fetchMock,
    };
  }
);

const IMAGE_COUNT = MAX_REMOTE_IMAGE_DOWNLOADS_IN_FLIGHT + 2;

const imageUrls = Array.from(
  { length: IMAGE_COUNT },
  (_, index) => `https://images.example.test/pic-${index}.png`
);

function bytesFor(url: string): Buffer {
  return Buffer.from(`bytes of ${url}`);
}

function buildParser(
  remoteImageDownloads?: ReturnType<typeof createRemoteImageDownloader>
) {
  const images = imageUrls.map((url) => `<img src="${url}" />`).join('');
  const html = `<html><head><title>Deck</title></head><body><article>
<ul class="toggle"><li><details open="">
  <summary>Question</summary>
  <div>${images}</div>
</details></li></ul>
</article></body></html>`;
  return new DeckParser({
    name: 'deck.html',
    settings: new CardOption({ cherry: 'false' }),
    files: [{ name: 'deck.html', contents: html }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
    remoteImageDownloads,
  });
}

beforeEach(() => {
  setupTests();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url) => bytesFor(url));
});

describe('DeckParser remote image download slots', () => {
  test('downloads every image beyond five and names each by its bytes', async () => {
    const parser = buildParser();

    await parser.writeDeckInfo(new Workspace(true, 'fs'));

    const card = parser.payload[0].cards[0];
    const expectedNames = imageUrls.map(
      (url) => `${getUniqueFileName(bytesFor(url).toString('binary'))}.png`
    );
    expect(card.media).toEqual(expectedNames);
    expect(parser.droppedImageCount).toBe(0);
  });

  test('asks for every image within the size cap, the idle timeout and the 15 minute deadline', async () => {
    const parser = buildParser();

    await parser.writeDeckInfo(new Workspace(true, 'fs'));

    expect(fetchMock.mock.calls).toEqual(
      imageUrls.map((url) => [
        url,
        {
          maxBytes: MAX_REMOTE_IMAGE_BYTES,
          deadlineMs: 15 * 60 * 1000,
          idleTimeoutMs: REMOTE_IMAGE_IDLE_TIMEOUT_MS,
        },
      ])
    );
  });

  test('downloads through the slots of the upload it belongs to', async () => {
    const uploadSlots = vi.fn(createRemoteImageDownloader());
    const parser = buildParser(uploadSlots);

    await parser.writeDeckInfo(new Workspace(true, 'fs'));

    expect(uploadSlots.mock.calls).toEqual(
      imageUrls.map((url) => [url, REMOTE_IMAGE_IDLE_TIMEOUT_MS])
    );
  });
});
