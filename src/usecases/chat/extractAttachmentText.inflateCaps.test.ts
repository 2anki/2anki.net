import { vi, type MockInstance } from 'vitest';
import zlib from 'zlib';
import { strToU8, zipSync } from 'fflate';

import {
  extractAttachmentText,
  MAX_REQUEST_INFLATED_BYTES,
  MAX_TEXT_PER_FILE,
  MAX_ZIP_TEXT_ENTRY_BYTES,
  ZIP_MIME,
} from './extractAttachmentText';
import type { ChatAttachment } from './buildAttachmentBlocks';
import {
  zipDeclaringInflatedSize,
  zipWithUndecodableEntries,
} from '../../test/fakes/zipsUnderstatingTheirSize';
import { storedZipOfSharedRecord } from '../../test/fakes/unusualZips';

const OWNER = 4242;
const TINY_DECLARED_SIZE = 10;

function zipAttachment(data: Buffer): ChatAttachment {
  return { mimeType: ZIP_MIME, data, fileName: 'export.zip' };
}

function pageOfBytes(label: string, bytes: number): Uint8Array {
  const head = `<p>${label}</p><script>`;
  const tail = '</script>';
  return strToU8(head + 'x'.repeat(bytes - head.length - tail.length) + tail);
}

describe('extractAttachmentText inflated byte caps', () => {
  let warn: MockInstance<typeof console.warn>;
  let inflateRaw: MockInstance<typeof zlib.inflateRawSync>;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    inflateRaw = vi.spyOn(zlib, 'inflateRawSync');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('drops an entry that inflates past the entry cap while declaring a tiny size, and keeps the normal ones', async () => {
    const zip = zipDeclaringInflatedSize(
      {
        'before.html': strToU8('<p>notes before</p>'),
        'bomb.html': pageOfBytes('bomb', 3 * MAX_ZIP_TEXT_ENTRY_BYTES),
        'after.md': strToU8('notes after'),
      },
      TINY_DECLARED_SIZE
    );

    const result = await extractAttachmentText([zipAttachment(zip)], OWNER);

    expect(result).toEqual([
      { fileName: 'export.zip', text: 'notes before\n\nnotes after' },
    ]);
    expect(warn).toHaveBeenCalledWith('[chat] skipped an archive attachment', {
      reason: 'entries over the inflated byte cap',
      skippedEntries: 1,
      maxEntryBytes: MAX_ZIP_TEXT_ENTRY_BYTES,
      maxRequestBytes: MAX_REQUEST_INFLATED_BYTES,
    });
  });

  it('stops reading once entries under the entry cap together pass the request cap', async () => {
    const pageBytes = MAX_ZIP_TEXT_ENTRY_BYTES - 1024;
    const pagesTheRequestCapAdmits = Math.floor(
      MAX_REQUEST_INFLATED_BYTES / pageBytes
    );
    const pages: Record<string, Uint8Array> = {};
    for (let index = 0; index <= pagesTheRequestCapAdmits; index++) {
      pages[`page-${index}.html`] = pageOfBytes(`page ${index}`, pageBytes);
    }
    const zip = zipDeclaringInflatedSize(pages, TINY_DECLARED_SIZE);

    const result = await extractAttachmentText([zipAttachment(zip)], OWNER);

    expect(result[0].text).toBe(
      Array.from(
        { length: pagesTheRequestCapAdmits },
        (_, index) => `page ${index}`
      ).join('\n\n')
    );
  });

  it('charges the request cap across every zip in one message', async () => {
    const pageBytes = MAX_ZIP_TEXT_ENTRY_BYTES - 1024;
    const zipsTheRequestCapAdmits = Math.floor(
      MAX_REQUEST_INFLATED_BYTES / pageBytes
    );
    const attachments = Array.from(
      { length: zipsTheRequestCapAdmits + 1 },
      (_, index) => ({
        mimeType: ZIP_MIME,
        data: zipDeclaringInflatedSize(
          { 'page.html': pageOfBytes(`zip ${index}`, pageBytes) },
          TINY_DECLARED_SIZE
        ),
        fileName: `export-${index}.zip`,
      })
    );

    const result = await extractAttachmentText(attachments, OWNER);

    expect(result.map((file) => file.text)).toEqual(
      Array.from({ length: zipsTheRequestCapAdmits }, (_, i) => `zip ${i}`)
    );
  });

  it('inflates no entry of a later zip once the request cap is spent', async () => {
    const spender = zipDeclaringInflatedSize(
      {
        'one.html': pageOfBytes('one', MAX_ZIP_TEXT_ENTRY_BYTES),
        'two.html': pageOfBytes('two', MAX_ZIP_TEXT_ENTRY_BYTES),
        'three.html': pageOfBytes('three', MAX_ZIP_TEXT_ENTRY_BYTES),
      },
      TINY_DECLARED_SIZE
    );
    const later = zipDeclaringInflatedSize(
      Object.fromEntries(
        Array.from({ length: 50 }, (_, index) => [
          `later-${index}.html`,
          pageOfBytes(`later ${index}`, 4096),
        ])
      ),
      TINY_DECLARED_SIZE
    );

    const result = await extractAttachmentText(
      [
        zipAttachment(spender),
        { ...zipAttachment(later), fileName: 'later.zip' },
      ],
      OWNER
    );

    expect(result.map((file) => file.fileName)).toEqual(['export.zip']);
    expect(inflateRaw).toHaveBeenCalledTimes(2);
  });

  it('drops a stored entry whose copied bytes pass the entry cap though it declares a tiny size', async () => {
    const zip = zipDeclaringInflatedSize(
      {
        'big.html': [
          pageOfBytes('stored', MAX_ZIP_TEXT_ENTRY_BYTES + 1),
          { level: 0 },
        ],
        'small.html': [strToU8('<p>small stored page</p>'), { level: 0 }],
      },
      TINY_DECLARED_SIZE
    );

    const result = await extractAttachmentText([zipAttachment(zip)], OWNER);

    expect(result[0].text).toBe('small stored page');
  });

  it('reads a stored entry by its copied bytes when it declares a far larger size', async () => {
    const page = Buffer.from('<p>stored page</p>');
    const zip = storedZipOfSharedRecord(page, [
      {
        name: 'page.html',
        size: page.length,
        originalSize: 4 * MAX_REQUEST_INFLATED_BYTES,
      },
    ]);

    const result = await extractAttachmentText([zipAttachment(zip)], OWNER);

    expect(result[0].text).toBe('stored page');
  });

  it('drops an entry whose deflate data does not decode and keeps reading the rest', async () => {
    const zip = zipDeclaringInflatedSize(
      {
        'broken.html': strToU8(`<p>broken</p>${'y'.repeat(4096)}`),
        'whole.md': strToU8('whole notes'),
      },
      TINY_DECLARED_SIZE
    );
    const broken = zipWithUndecodableEntries(zip, ['broken.html']);

    const result = await extractAttachmentText([zipAttachment(broken)], OWNER);

    expect(result[0].text).toBe('whole notes');
  });

  it('inflates no further entry once a zip has given enough text for one file', async () => {
    const chapter = 'y'.repeat(MAX_TEXT_PER_FILE / 2 + 1);
    const zip = Buffer.from(
      zipSync({
        'one.md': strToU8(chapter),
        'two.md': strToU8(chapter),
        'three.md': strToU8(chapter),
      })
    );

    const [result] = await extractAttachmentText([zipAttachment(zip)], OWNER);

    expect(inflateRaw).toHaveBeenCalledTimes(2);
    expect(result.text.slice(0, chapter.length)).toBe(chapter);
  });
});
