import * as XLSX from 'xlsx';

import { handBuiltZip } from '../../../test/fakes/workbookArchives';
import { ZipDecompressedTooLargeError } from '../../../lib/zip/zipTooLargeErrors';
import { refuseOversizedWorkbookArchive } from './workbookArchiveLimits';

function sheetjsBufferBytes(zip: Buffer): number {
  const container = XLSX.CFB.read(zip, { type: 'buffer' });
  const part = container.FileIndex.find(
    (entry: { name: string }) => entry.name === 'part.xml'
  ) as { content?: unknown } | undefined;
  if (part?.content == null) throw new Error('SheetJS did not read part.xml');
  return (part.content as Uint8Array).buffer.byteLength;
}

function partOfLength(length: number): Buffer {
  return Buffer.from(
    Array.from({ length }, (_, i) =>
      String.fromCharCode(97 + ((i * 7) % 26))
    ).join('')
  );
}

describe('a part that declares no size', () => {
  it.each([229_378, 491_522])(
    'is charged at least the buffer SheetJS grows for %i inflated bytes',
    (inflatedBytes) => {
      const zip = handBuiltZip([
        {
          name: 'part.xml',
          content: partOfLength(inflatedBytes),
          dataDescriptor: true,
        },
      ]);
      const allocated = sheetjsBufferBytes(zip);

      expect(() =>
        refuseOversizedWorkbookArchive(zip, {
          maxEntries: 10,
          maxInflatedBytes: allocated - 1,
        })
      ).toThrow(ZipDecompressedTooLargeError);
    }
  );
});
