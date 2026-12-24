import { vi, type MockedFunction } from 'vitest';
import { strToU8 } from 'fflate';

import { decompress } from './decompress';
import { processAndPrepareArchiveData } from './processAndPrepareArchiveData';
import { File } from './types';
import { RECOVERY_TOO_LARGE_MESSAGE } from './ZipRecoveryTooLargeError';

vi.mock('./decompress');

const mockedDecompress = decompress as MockedFunction<typeof decompress>;
const archive = strToU8('archive bytes');
const budget = {
  maxBytes: 1000,
  maxTextBytes: 1000,
  maxEntries: 1000,
  maxTotalEntries: 2000,
  timeoutMs: 1000,
};

function fileOnDisk(
  name: string,
  text: string
): { file: File; reads: () => number } {
  let reads = 0;
  const file: File = { name, size: text.length };
  Object.defineProperty(file, 'contents', {
    enumerable: true,
    get() {
      reads += 1;
      return strToU8(text);
    },
  });
  return { file, reads: () => reads };
}

describe('processAndPrepareArchiveData', () => {
  beforeEach(() => {
    mockedDecompress.mockReset();
  });

  it('decodes supported files and leaves other files unread on disk', async () => {
    const page = fileOnDisk('/w/page.html', '<p>hi</p>');
    const photo = fileOnDisk('/w/photo.png', 'png bytes');
    mockedDecompress.mockResolvedValue({
      files: [page.file, photo.file],
      entries: 2,
      directories: 0,
    });

    const { files } = await processAndPrepareArchiveData(
      archive,
      false,
      budget
    );

    expect(files[0]).toEqual({ name: '/w/page.html', contents: '<p>hi</p>' });
    expect(files[1].name).toBe('/w/photo.png');
    expect(photo.reads()).toBe(0);
  });

  it("hands the upload's remaining size and time to the extraction", async () => {
    mockedDecompress.mockResolvedValue({
      files: [],
      entries: 0,
      directories: 0,
    });

    await processAndPrepareArchiveData(archive, false, budget);

    expect(mockedDecompress).toHaveBeenCalledWith(archive, budget);
  });

  it('refuses before reading text past the memory budget', async () => {
    const small = fileOnDisk('/w/a.html', 'aaaa');
    const large = fileOnDisk('/w/b.html', 'b'.repeat(100));
    mockedDecompress.mockResolvedValue({
      files: [small.file, large.file],
      entries: 2,
      directories: 0,
    });

    await expect(
      processAndPrepareArchiveData(archive, false, {
        ...budget,
        maxTextBytes: 50,
      })
    ).rejects.toThrow(RECOVERY_TOO_LARGE_MESSAGE);
    expect(large.reads()).toBe(0);
  });

  it('passes on every entry and folder the extraction wrote, not only its files', async () => {
    const page = fileOnDisk('/w/pages/page.html', '<p>hi</p>');
    mockedDecompress.mockResolvedValue({
      files: [page.file],
      entries: 7,
      directories: 3,
    });

    const recovered = await processAndPrepareArchiveData(
      archive,
      false,
      budget
    );

    expect(recovered).toMatchObject({ entries: 7, directories: 3 });
    expect(recovered.files.map((file) => file.name)).toEqual([
      '/w/pages/page.html',
    ]);
  });
});
