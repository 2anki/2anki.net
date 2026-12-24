import { vi, type MockedFunction, type MockInstance } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import * as cheerio from 'cheerio';

import {
  extractAttachmentText,
  buildAttachmentTextBlock,
  isTextExtractableMime,
  ZIP_MIME,
  DOCX_MIME,
  MARKDOWN_MIME,
  PLAIN_TEXT_MIME,
  MAX_TEXT_PER_FILE,
  MAX_REQUEST_INFLATED_BYTES,
  MAX_ZIP_ENTRY_PARSE_CHARS,
  MAX_REQUEST_PARSE_CHARS,
  MAX_CHAT_WORD_BODY_BYTES,
} from './extractAttachmentText';
import type { ChatAttachment } from './buildAttachmentBlocks';
import { MAX_ARCHIVE_ENTRIES } from '../../lib/zip/zipLimits';
import { storedZipOfSharedRecord } from '../../test/fakes/unusualZips';
import { ConversionProcessPool } from '../../lib/conversionProcessPool';
import {
  CHAT_DOCX_RUN_LIMIT_MS,
  resetConversionPoolForTesting,
  shutdownConversionPool,
} from '../../lib/conversionPool';
import { rebuildTaskError } from '../../lib/conversionChildProtocol';
import {
  ConversionChildCrashedError,
  ConversionTimedOutError,
  createWorkerTerminationError,
} from '../../lib/workerTermination';

vi.mock('cheerio', async (importOriginal) => {
  const actual = await importOriginal<typeof import('cheerio')>();
  return { ...actual, load: vi.fn(actual.load) };
});

const loadSpy = cheerio.load as MockedFunction<typeof cheerio.load>;

let runTask: MockInstance<ConversionProcessPool['runTask']>;

function notionZip(files: Record<string, string>): Buffer {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, contents] of Object.entries(files)) {
    entries[name] = strToU8(contents);
  }
  return Buffer.from(zipSync(entries));
}

const ENTRIES_PER_REQUEST_BUDGET =
  MAX_REQUEST_PARSE_CHARS / MAX_ZIP_ENTRY_PARSE_CHARS;

function parseHeavyPages(count: number): Record<string, string> {
  const pages: Record<string, string> = {};
  for (let n = 1; n <= count; n += 1) {
    pages[`page-${n}.html`] =
      `<p>page ${n}</p><!--${'x'.repeat(MAX_ZIP_ENTRY_PARSE_CHARS)}-->`;
  }
  return pages;
}

function wordDocumentZip(): Buffer {
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      '_rels/.rels': strToU8('<Relationships/>'),
      'word/document.xml': strToU8(
        '<w:document><w:body><w:p><w:r><w:t>Docx body text</w:t></w:r></w:p></w:body></w:document>'
      ),
    })
  );
}

function docxAttachment(data: Buffer = wordDocumentZip()): ChatAttachment {
  return { mimeType: DOCX_MIME, data, fileName: 'essay.docx' };
}

function docxDeclaringPartSizes(
  originalSizes: number[],
  bodyOriginalSize?: number
): Buffer {
  const part = Buffer.from('<w:document/>');
  return storedZipOfSharedRecord(part, [
    {
      name: 'word/document.xml',
      size: part.length,
      originalSize: bodyOriginalSize ?? part.length,
    },
    ...originalSizes.map((originalSize, index) => ({
      name: `word/part-${index}.xml`,
      size: part.length,
      originalSize,
    })),
  ]);
}

describe('isTextExtractableMime', () => {
  it.each([ZIP_MIME, DOCX_MIME, MARKDOWN_MIME, PLAIN_TEXT_MIME])(
    'returns true for %s',
    (mime) => {
      expect(isTextExtractableMime(mime)).toBe(true);
    }
  );

  it.each(['application/pdf', 'image/png', 'image/jpeg'])(
    'returns false for %s',
    (mime) => {
      expect(isTextExtractableMime(mime)).toBe(false);
    }
  );
});

describe('extractAttachmentText', () => {
  beforeEach(() => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    runTask = vi.spyOn(ConversionProcessPool.prototype, 'runTask');
    loadSpy.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetConversionPoolForTesting();
  });

  it('reads markdown attachments as UTF-8', async () => {
    const attachment: ChatAttachment = {
      mimeType: MARKDOWN_MIME,
      data: Buffer.from('# Title\n\nSome **markdown** body.', 'utf8'),
      fileName: 'notes.md',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result).toEqual([
      { fileName: 'notes.md', text: '# Title\n\nSome **markdown** body.' },
    ]);
  });

  it('reads plain text attachments as UTF-8', async () => {
    const attachment: ChatAttachment = {
      mimeType: PLAIN_TEXT_MIME,
      data: Buffer.from('plain notes here', 'utf8'),
      fileName: 'scratch.txt',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result).toEqual([
      { fileName: 'scratch.txt', text: 'plain notes here' },
    ]);
  });

  it('extracts text from a Notion .zip export, stripping HTML tags', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'Page abc.html':
          '<html><body><h1>Mitochondria</h1><p>Powerhouse of the cell.</p></body></html>',
      }),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result).toHaveLength(1);
    expect(result[0].fileName).toBe('export.zip');
    expect(result[0].text).toContain('Mitochondria');
    expect(result[0].text).toContain('Powerhouse of the cell.');
    expect(result[0].text).not.toContain('<h1>');
  });

  it('ignores hidden and __MACOSX entries in a zip', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        '__MACOSX/._Page.html': '<html><body>junk</body></html>',
        'Real.html': '<html><body><p>Real content</p></body></html>',
      }),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result[0].text).toContain('Real content');
    expect(result[0].text).not.toContain('junk');
  });

  it('does not extract a zip entry whose name escapes via ..', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        '../escape.html': '<html><body><p>escaped</p></body></html>',
        'safe.html': '<html><body><p>safe content</p></body></html>',
      }),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result[0].text).toContain('safe content');
    expect(result[0].text).not.toContain('escaped');
  });

  it('reads the start of a single page of several megabytes', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'big.html': `<p>big page ${'a'.repeat(5 * 1024 * 1024)}</p>`,
      }),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result[0].text.startsWith('big page aaa')).toBe(true);
    expect(result[0].text.length).toBe(
      MAX_TEXT_PER_FILE + '\n[…truncated]'.length
    );
  });

  it('hands cheerio only a bounded prefix of a large html entry', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'big.html': `<p>big page ${'a'.repeat(5 * 1024 * 1024)}</p>`,
      }),
      fileName: 'export.zip',
    };

    await extractAttachmentText([attachment]);

    expect(loadSpy).toHaveBeenCalledTimes(1);
    const parsedHtml = loadSpy.mock.calls[0][0];
    expect(typeof parsedHtml).toBe('string');
    expect((parsedHtml as string).length).toBe(MAX_ZIP_ENTRY_PARSE_CHARS);
  });

  it('hands cheerio a whole-character prefix of an html entry of multi-byte text', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'big.html': `<p>${'€😀'.repeat(MAX_ZIP_ENTRY_PARSE_CHARS)}</p>`,
      }),
      fileName: 'export.zip',
    };

    await extractAttachmentText([attachment]);

    const parsedHtml = loadSpy.mock.calls[0][0] as string;
    expect(parsedHtml).toBe(
      `<p>${'€😀'.repeat(MAX_ZIP_ENTRY_PARSE_CHARS)}`.slice(
        0,
        MAX_ZIP_ENTRY_PARSE_CHARS
      )
    );
  });

  it('skips a zip entry larger than the whole decompressed budget', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'small.html': '<p>small page</p>',
        'huge.html': `<p>huge page ${'a'.repeat(MAX_REQUEST_INFLATED_BYTES)}</p>`,
      }),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result[0].text).toBe('small page');
  });

  it('stops reading zip entries once their decompressed total passes the budget', async () => {
    const scriptBytes = 6 * 1024 * 1024;
    const pagesTheByteCeilingAdmits = Math.floor(
      MAX_REQUEST_INFLATED_BYTES / scriptBytes
    );
    expect(pagesTheByteCeilingAdmits).toBeLessThan(ENTRIES_PER_REQUEST_BUDGET);
    const pages: Record<string, string> = {};
    const pageCount = pagesTheByteCeilingAdmits + 1;
    for (let index = 0; index < pageCount; index++) {
      pages[`page-${index}.html`] =
        `<p>page ${index}</p><script>${'x'.repeat(scriptBytes)}</script>`;
    }
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip(pages),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result[0].text).toBe(
      Array.from(
        { length: pagesTheByteCeilingAdmits },
        (_, index) => `page ${index}`
      ).join('\n\n')
    );
  });

  it('does not count non-text zip entries toward the budget', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: Buffer.from(
        zipSync({
          'photo.png': new Uint8Array(MAX_REQUEST_INFLATED_BYTES + 1),
          'notes.html': strToU8('<p>notes after the photo</p>'),
        })
      ),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result[0].text).toBe('notes after the photo');
  });

  it('charges stored zip entries their copied size when they declare an inflated size of 0', async () => {
    const page = Buffer.from(
      `<p>page</p><script>${'x'.repeat(5 * 1024 * 1024)}</script>`
    );
    expect(Math.floor(MAX_REQUEST_INFLATED_BYTES / page.length)).toBeLessThan(
      ENTRIES_PER_REQUEST_BUDGET
    );
    const entryCount = 20;
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: storedZipOfSharedRecord(
        page,
        Array.from({ length: entryCount }, (_, index) => ({
          name: `page-${index}.html`,
          size: page.length,
          originalSize: 0,
        }))
      ),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result[0].text.split('page')).toHaveLength(
      Math.floor(MAX_REQUEST_INFLATED_BYTES / page.length) + 1
    );
  });

  it('reads nothing from a zip with more entries than the archive ceiling', async () => {
    const page = Buffer.from('<p>notes past the ceiling</p>');
    const entries = Array.from({ length: MAX_ARCHIVE_ENTRIES }, () => ({
      name: 'photo.png',
      size: page.length,
      originalSize: page.length,
    }));
    entries.push({
      name: 'notes.html',
      size: page.length,
      originalSize: page.length,
    });
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: storedZipOfSharedRecord(page, entries),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result).toEqual([]);
  });

  it('extracts text from a .docx converted in the conversion child under the chat run limit', async () => {
    runTask.mockResolvedValue('<h2>Heading</h2><p>Docx body text</p>');
    const attachment = docxAttachment();

    const result = await extractAttachmentText([attachment]);

    expect(runTask).toHaveBeenCalledTimes(1);
    expect(runTask).toHaveBeenCalledWith(
      { type: 'docx-html', data: attachment.data },
      undefined,
      undefined,
      CHAT_DOCX_RUN_LIMIT_MS
    );
    expect(result[0].fileName).toBe('essay.docx');
    expect(result[0].text).toContain('Heading');
    expect(result[0].text).toContain('Docx body text');
  });

  it('rejects early, before the isolated conversion, a docx whose directory declares a Word body past the chat ceiling', async () => {
    runTask.mockResolvedValue('<p>converted</p>');
    expect(MAX_CHAT_WORD_BODY_BYTES).toBeLessThan(MAX_REQUEST_INFLATED_BYTES);
    const attachment = docxAttachment(
      docxDeclaringPartSizes([], MAX_CHAT_WORD_BODY_BYTES + 1)
    );

    const result = await extractAttachmentText([attachment]);

    expect(runTask).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  it('converts a docx whose directory declares a Word body at the chat ceiling', async () => {
    runTask.mockResolvedValue('<p>Docx body text</p>');
    const attachment = docxAttachment(
      docxDeclaringPartSizes([], MAX_CHAT_WORD_BODY_BYTES)
    );

    const result = await extractAttachmentText([attachment]);

    expect(result).toEqual([
      { fileName: 'essay.docx', text: 'Docx body text' },
    ]);
  });

  it.each([
    ['0', 0],
    ['0xFFFFFFFF', 0xffffffff],
  ])(
    'rejects early, before the isolated conversion, a docx whose directory declares the unknown Word body size %s',
    async (_case, bodyOriginalSize) => {
      runTask.mockResolvedValue('<p>converted</p>');
      const attachment = docxAttachment(
        docxDeclaringPartSizes([], bodyOriginalSize)
      );

      const result = await extractAttachmentText([attachment]);

      expect(runTask).not.toHaveBeenCalled();
      expect(result).toEqual([]);
    }
  );

  it('rejects early, before the isolated conversion, a docx whose directory has no Word body', async () => {
    runTask.mockResolvedValue('<p>converted</p>');
    const attachment = docxAttachment(
      notionZip({ '[Content_Types].xml': '<Types/>' })
    );

    const result = await extractAttachmentText([attachment]);

    expect(runTask).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  it('rejects early, before the isolated conversion, a docx whose directory declares more entries than the archive ceiling', async () => {
    runTask.mockResolvedValue('<p>converted</p>');
    const attachment = docxAttachment(
      docxDeclaringPartSizes(
        Array.from({ length: MAX_ARCHIVE_ENTRIES + 1 }, () => 13)
      )
    );

    const result = await extractAttachmentText([attachment]);

    expect(runTask.mock.calls.length).toBe(0);
    expect(result).toEqual([]);
  });

  it('rejects early, before the isolated conversion, a docx whose directory declares an inflated size past the request budget', async () => {
    runTask.mockResolvedValue('<p>converted</p>');
    const half = MAX_REQUEST_INFLATED_BYTES / 2;
    const attachment = docxAttachment(docxDeclaringPartSizes([half, half + 1]));

    const result = await extractAttachmentText([attachment]);

    expect(runTask).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  it('charges a docx its declared inflated size against a later zip', async () => {
    runTask.mockResolvedValue('<p>Docx body text</p>');
    const page = '<p>notes after the docx</p>';
    const attachments: ChatAttachment[] = [
      docxAttachment(
        docxDeclaringPartSizes([MAX_REQUEST_INFLATED_BYTES - page.length + 1])
      ),
      {
        mimeType: ZIP_MIME,
        data: notionZip({ 'notes.html': page }),
        fileName: 'later.zip',
      },
    ];

    const result = await extractAttachmentText(attachments);

    expect(result).toEqual([
      { fileName: 'essay.docx', text: 'Docx body text' },
    ]);
  });

  it('rejects early, before the isolated conversion, a docx once earlier zip entries spent the inflated budget', async () => {
    runTask.mockResolvedValue('<p>Docx body text</p>');
    const page = Buffer.from('<p>first export</p>');
    const attachments: ChatAttachment[] = [
      {
        mimeType: ZIP_MIME,
        data: storedZipOfSharedRecord(page, [
          {
            name: 'page.html',
            size: page.length,
            originalSize: MAX_REQUEST_INFLATED_BYTES,
          },
        ]),
        fileName: 'first.zip',
      },
      docxAttachment(),
    ];

    const result = await extractAttachmentText(attachments);

    expect(runTask).not.toHaveBeenCalled();
    expect(result.map((file) => file.fileName)).toEqual(['first.zip']);
  });

  it.each([
    [
      'its child crashed',
      'crashed',
      () =>
        new ConversionChildCrashedError({
          exitCode: null,
          signal: 'SIGKILL',
          lastRssBytes: null,
          reason: 'conversion_process_crashed',
        }),
    ],
    [
      'it ran past the chat run limit',
      'timed_out',
      () => new ConversionTimedOutError(CHAT_DOCX_RUN_LIMIT_MS),
    ],
    [
      'the server is shutting down',
      'shutdown',
      () => createWorkerTerminationError(),
    ],
    [
      'the converter failed inside the child',
      'failed',
      () =>
        rebuildTaskError({
          name: 'Error',
          message: 'docx_parse_failed: detail from inside the document',
        }),
    ],
  ])(
    'skips a docx whose isolated conversion failed because %s and still reads the next attachment',
    async (_case, reason, failure) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      runTask.mockRejectedValueOnce(failure());

      const result = await extractAttachmentText([
        docxAttachment(),
        {
          mimeType: PLAIN_TEXT_MIME,
          data: Buffer.from('notes after the essay', 'utf8'),
          fileName: 'notes.txt',
        },
      ]);

      expect(result).toEqual([
        { fileName: 'notes.txt', text: 'notes after the essay' },
      ]);
      expect(warn).toHaveBeenCalledWith(
        '[chat] skipped a docx attachment the conversion child did not convert',
        { reason }
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
        'detail from inside the document'
      );
    }
  );

  it('skips a docx without reaching the pool once the server has begun shutting down', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await shutdownConversionPool();

    const result = await extractAttachmentText([docxAttachment()]);

    expect(runTask).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  const longBlankRun = ' \t'.repeat(100_000);

  it.each([
    [
      'spaces and tabs before line breaks',
      '<p>line one \t\nline two  \n\n\n\nline three</p>',
      'line one\nline two\n\nline three',
    ],
    [
      'a non-breaking space before a line break',
      '<p>a\u00a0\nb</p>',
      'a\u00a0\nb',
    ],
    [
      'a long blank run that never reaches a line break',
      `<p>a${longBlankRun}b</p>`,
      `a${longBlankRun}b`.slice(0, MAX_TEXT_PER_FILE) + '\n[…truncated]',
    ],
    [
      'a long blank run that ends in a line break',
      `<p>a${longBlankRun}\nb</p>`,
      'a\nb',
    ],
  ])('trims line ends in html text: %s', async (_case, html, expected) => {
    runTask.mockResolvedValue(html);

    const result = await extractAttachmentText([docxAttachment()]);

    expect(result[0].text).toBe(expected);
  });

  it('stops parsing entries of one zip once the request parse budget is spent', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip(parseHeavyPages(ENTRIES_PER_REQUEST_BUDGET + 1)),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment]);

    expect(loadSpy).toHaveBeenCalledTimes(ENTRIES_PER_REQUEST_BUDGET);
    expect(result[0].text).toContain(`page ${ENTRIES_PER_REQUEST_BUDGET}`);
    expect(result[0].text).not.toContain(
      `page ${ENTRIES_PER_REQUEST_BUDGET + 1}`
    );
  });

  it('does not parse a later attachment once the request parse budget is spent', async () => {
    runTask.mockResolvedValue('<p>Docx body text</p>');
    const attachments: ChatAttachment[] = [
      {
        mimeType: ZIP_MIME,
        data: notionZip(parseHeavyPages(ENTRIES_PER_REQUEST_BUDGET)),
        fileName: 'first.zip',
      },
      {
        mimeType: ZIP_MIME,
        data: notionZip({ 'second.html': '<p>second export</p>' }),
        fileName: 'second.zip',
      },
      docxAttachment(),
    ];

    const result = await extractAttachmentText(attachments);

    expect(result.map((file) => file.fileName)).toEqual(['first.zip']);
    expect(loadSpy).toHaveBeenCalledTimes(ENTRIES_PER_REQUEST_BUDGET);
    expect(runTask).not.toHaveBeenCalled();
  });

  it('still reads a plain text attachment after the request parse budget is spent', async () => {
    const attachments: ChatAttachment[] = [
      {
        mimeType: ZIP_MIME,
        data: notionZip(parseHeavyPages(ENTRIES_PER_REQUEST_BUDGET)),
        fileName: 'first.zip',
      },
      {
        mimeType: PLAIN_TEXT_MIME,
        data: Buffer.from('plain notes', 'utf8'),
        fileName: 'notes.txt',
      },
    ];

    const result = await extractAttachmentText(attachments);

    expect(result.map((file) => file.text)).toEqual([
      Array.from(
        { length: ENTRIES_PER_REQUEST_BUDGET },
        (_, index) => `page ${index + 1}`
      ).join('\n\n'),
      'plain notes',
    ]);
  });

  it('skips image and pdf attachments', async () => {
    const attachments: ChatAttachment[] = [
      {
        mimeType: 'image/png',
        data: Buffer.from([0x89, 0x50]),
        fileName: 'a.png',
      },
      {
        mimeType: 'application/pdf',
        data: Buffer.from([0x25, 0x50]),
        fileName: 'b.pdf',
      },
    ];

    const result = await extractAttachmentText(attachments);

    expect(result).toEqual([]);
  });

  it('truncates a single file over the per-file cap with a marker', async () => {
    const big = 'x'.repeat(MAX_TEXT_PER_FILE + 5_000);
    const attachment: ChatAttachment = {
      mimeType: PLAIN_TEXT_MIME,
      data: Buffer.from(big, 'utf8'),
      fileName: 'big.txt',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result[0].text.length).toBeLessThanOrEqual(MAX_TEXT_PER_FILE + 20);
    expect(result[0].text).toContain('truncated');
  });

  it('drops empty extractions', async () => {
    const attachment: ChatAttachment = {
      mimeType: PLAIN_TEXT_MIME,
      data: Buffer.from('   \n  ', 'utf8'),
      fileName: 'blank.txt',
    };

    const result = await extractAttachmentText([attachment]);

    expect(result).toEqual([]);
  });
});

describe('buildAttachmentTextBlock', () => {
  it('wraps each file in a named file block', () => {
    const block = buildAttachmentTextBlock([
      { fileName: 'a.md', text: 'first' },
      { fileName: 'b.txt', text: 'second' },
    ]);

    expect(block).toContain('<file name="a.md">\nfirst\n</file>');
    expect(block).toContain('<file name="b.txt">\nsecond\n</file>');
  });

  it('returns empty string for no extracted files', () => {
    expect(buildAttachmentTextBlock([])).toBe('');
  });
});
