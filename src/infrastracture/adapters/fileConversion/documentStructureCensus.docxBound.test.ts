import { vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import mammoth from 'mammoth';

import {
  CENSUS_MAX_DOCX_TEXT_BYTES,
  CENSUS_MAX_HTML_CHARS,
  CensusAllowance,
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
import {
  conversionChildInProcess,
  crashedConversionChild,
} from '../../../test/fakes/conversionChildInProcess';
import { CENSUS_DOCX_RUN_LIMIT_MS } from '../../../lib/conversionPool';

const LARGE_INPUT_TIMEOUT_MS = 30_000;
const END_RECORD = 0x06054b50;

function wordPackage(partName: string, entryName: string, text: string) {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/${partName}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${partName}"/>
</Relationships>`;
  const document = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`;
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(contentTypes),
      '_rels/.rels': strToU8(rels),
      [entryName]: strToU8(document),
    })
  );
}

function withEndRecordCount(zip: Buffer, count: number): Buffer {
  const patched = Buffer.from(zip);
  const end = patched.lastIndexOf(
    Buffer.from([0x50, 0x4b, 0x05, 0x06]),
    patched.length - 22
  );
  expect(patched.readUInt32LE(end)).toBe(END_RECORD);
  patched.writeUInt16LE(count, end + 8);
  patched.writeUInt16LE(count, end + 10);
  return patched;
}

const overCapText = () => 'a'.repeat(CENSUS_MAX_DOCX_TEXT_BYTES + 1);

const wordDocumentsTheDirectoryUndersells: [string, () => Buffer][] = [
  [
    'keeps its main document under word/media/',
    () =>
      wordPackage(
        'word/media/document.xml',
        'word/media/document.xml',
        overCapText()
      ),
  ],
  [
    'names its main document word/media/../document.xml',
    () =>
      wordPackage(
        'word/document.xml',
        'word/media/../document.xml',
        overCapText()
      ),
  ],
  [
    'understates its entry count in the end record',
    () => withEndRecordCount(wordDocumentWithText(overCapText()), 1),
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

  it.each(wordDocumentsTheDirectoryUndersells)(
    'reads a Word document that %s only in the conversion child, and skips it when the child fails',
    async (_label, build) => {
      const docx = build();
      const runTask = crashedConversionChild();
      const convert = vi.spyOn(mammoth, 'convertToHtml');
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});

      const census = await censusUploadedFile({
        originalname: 'notes.docx',
        buffer: docx,
      });

      expect(census).toBeNull();
      expect(convert).not.toHaveBeenCalled();
      expect(runTask).toHaveBeenCalledTimes(1);
      expect(runTask.mock.calls[0][0]).toMatchObject({ type: 'docx-html' });
      expect(info.mock.calls).toEqual([
        ['[census] skipped a Word document', { reason: 'child_failed' }],
      ]);
    },
    LARGE_INPUT_TIMEOUT_MS
  );

  it('skips a Word document that declares more text than the cap without starting the child', async () => {
    const runTask = conversionChildInProcess();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const census = await censusUploadedFile({
      originalname: 'notes.docx',
      buffer: wordDocumentInflatingPastItsDeclaredSize(
        1024,
        CENSUS_MAX_DOCX_TEXT_BYTES + 1
      ),
    });

    expect(census).toBeNull();
    expect(runTask).not.toHaveBeenCalled();
    expect(info.mock.calls).toEqual([
      ['[census] skipped a Word document', { reason: 'over_caps' }],
    ]);
  });

  it('skips a Word document whose HTML comes back over the cap', async () => {
    const runTask = conversionChildInProcess(() =>
      Promise.resolve(`<p>${'a'.repeat(CENSUS_MAX_HTML_CHARS)}</p>`)
    );
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const census = await censusUploadedFile({
      originalname: 'notes.docx',
      buffer: wordDocumentWithText('Short notes'),
    });

    expect(census).toBeNull();
    expect(runTask.mock.calls[0][0]).toMatchObject({
      maxHtmlChars: CENSUS_MAX_HTML_CHARS + 1,
    });
    expect(info.mock.calls).toEqual([
      ['[census] skipped a Word document', { reason: 'html_over_cap' }],
    ]);
  });

  it('censuses a normal Word document in the conversion child under the census run limit', async () => {
    const runTask = conversionChildInProcess();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const census = await censusUploadedFile({
      originalname: 'notes.docx',
      buffer: wordDocumentWithText('The nephron filters blood.'),
    });

    expect(census).toMatchObject({ paragraphs: 1, words: 4, images: 0 });
    expect(runTask.mock.calls[0].slice(2)).toEqual([
      { kind: 'chat-docx', owner: 'census' },
      CENSUS_DOCX_RUN_LIMIT_MS,
    ]);
    expect(info).not.toHaveBeenCalled();
  });

  it('spends one allowance across the Word documents of a request', async () => {
    const runTask = conversionChildInProcess(() =>
      Promise.resolve('<p>notes</p>')
    );
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const allowance = new CensusAllowance();
    const threeMegabytes = 'a'.repeat(3 * 1024 * 1024);

    const first = await censusUploadedFile(
      { originalname: 'a.docx', buffer: wordDocumentWithText(threeMegabytes) },
      allowance
    );
    const second = await censusUploadedFile(
      { originalname: 'b.docx', buffer: wordDocumentWithText(threeMegabytes) },
      allowance
    );

    expect(first).toMatchObject({ paragraphs: 1 });
    expect(second).toBeNull();
    expect(runTask).toHaveBeenCalledTimes(1);
  });

  it(
    'counts the pictures of a Word document without reading them',
    async () => {
      conversionChildInProcess();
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
