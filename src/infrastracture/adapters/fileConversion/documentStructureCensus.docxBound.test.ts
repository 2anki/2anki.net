import { vi } from 'vitest';
import mammoth from 'mammoth';

import {
  CENSUS_MAX_DOCX_TEXT_BYTES,
  censusUploadedFile,
} from './documentStructureCensus';
import {
  wordDocumentInflatingPastItsDeclaredSize,
  wordDocumentWithText,
} from '../../../test/fakes/chatWordDocuments';
import {
  PICTURE_ENTRY,
  wordDocumentWithPicture,
} from '../../../test/fakes/wordDocumentWithPicture';
import { recordZipEntryReads } from '../../../test/fakes/recordZipEntryReads';

const LARGE_INPUT_TIMEOUT_MS = 30_000;

const oversizedWordDocuments: [string, () => Buffer][] = [
  [
    'declares more text than the cap',
    () =>
      wordDocumentInflatingPastItsDeclaredSize(
        1024,
        CENSUS_MAX_DOCX_TEXT_BYTES + 1
      ),
  ],
  [
    'inflates past the cap while declaring a small size',
    () =>
      wordDocumentInflatingPastItsDeclaredSize(
        CENSUS_MAX_DOCX_TEXT_BYTES + 1,
        1024
      ),
  ],
];

describe('censusUploadedFile on Word documents', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(oversizedWordDocuments)(
    'skips a Word document that %s without handing it to mammoth',
    async (_label, build) => {
      const docx = build();
      const convert = vi.spyOn(mammoth, 'convertToHtml');
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      const census = await censusUploadedFile({
        originalname: 'notes.docx',
        buffer: docx,
      });

      expect(census).toBeNull();
      expect(convert).not.toHaveBeenCalled();
      expect(info.mock.calls).toEqual([
        ['[census] skipped a Word document over the inflate caps'],
      ]);
    },
    LARGE_INPUT_TIMEOUT_MS
  );

  it('still censuses a normal Word document', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const census = await censusUploadedFile({
      originalname: 'notes.docx',
      buffer: wordDocumentWithText('The nephron filters blood.'),
    });

    expect(census).toMatchObject({ paragraphs: 1, words: 4, images: 0 });
    expect(info).not.toHaveBeenCalled();
  });

  it(
    'counts the pictures of a Word document without reading them',
    async () => {
      const read = recordZipEntryReads();

      const census = await censusUploadedFile({
        originalname: 'notes.docx',
        buffer: wordDocumentWithPicture(CENSUS_MAX_DOCX_TEXT_BYTES + 1),
      });

      expect(census).toMatchObject({ paragraphs: 2, words: 4, images: 1 });
      expect(read).toContain('word/document.xml');
      expect(read).not.toContain(PICTURE_ENTRY);
    },
    LARGE_INPUT_TIMEOUT_MS
  );
});
