import { vi, type MockedFunction, type MockInstance } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import * as htmlRead from '../../lib/htmlRead/readHtmlOffThread';

import {
  extractAttachmentText,
  buildAttachmentTextBlock,
  isTextExtractableMime,
  ChatAttachmentBusyError,
  ChatAttachmentNestedTooDeeplyError,
  ChatAttachmentUnreadableError,
  ZIP_MIME,
  DOCX_MIME,
  MARKDOWN_MIME,
  PLAIN_TEXT_MIME,
  MAX_TEXT_PER_FILE,
  MAX_REQUEST_INFLATED_BYTES,
  MAX_ZIP_ENTRY_PARSE_CHARS,
  MAX_REQUEST_PARSE_CHARS,
} from './extractAttachmentText';
import type { ChatAttachment } from './buildAttachmentBlocks';
import { MAX_ARCHIVE_ENTRIES } from '../../lib/zip/zipLimits';
import { storedZipOfSharedRecord } from '../../test/fakes/unusualZips';
import { wordDocumentWithText } from '../../test/fakes/chatWordDocuments';
import { ConversionProcessPool } from '../../lib/conversionProcessPool';
import {
  CHAT_DOCX_RUN_LIMIT_MS,
  resetConversionPoolForTesting,
} from '../../lib/conversionPool';
import { rebuildTaskError } from '../../lib/conversionChildProtocol';
import { HtmlNestedTooDeeplyError } from '../../lib/parser/htmlTooLargeToParse';
import {
  ConversionChildCrashedError,
  ConversionQueueRefusedError,
  ConversionTimedOutError,
  createWorkerTerminationError,
} from '../../lib/workerTermination';

vi.mock('../../lib/htmlRead/readHtmlOffThread', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../lib/htmlRead/readHtmlOffThread')
    >();
  return { ...actual, readHtmlOffThread: vi.fn(actual.readHtmlOffThread) };
});

const readSpy = htmlRead.readHtmlOffThread as MockedFunction<
  typeof htmlRead.readHtmlOffThread
>;

function parsedHtml(): string[] {
  return readSpy.mock.calls.map(([, html]) => html);
}

const OWNER = 4242;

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

function docxAttachment(): ChatAttachment {
  return {
    mimeType: DOCX_MIME,
    data: wordDocumentWithText('Docx body text'),
    fileName: 'essay.docx',
  };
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
    readSpy.mockClear();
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

    const result = await extractAttachmentText([attachment], OWNER);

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

    const result = await extractAttachmentText([attachment], OWNER);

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

    const result = await extractAttachmentText([attachment], OWNER);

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

    const result = await extractAttachmentText([attachment], OWNER);

    expect(result[0].text).toContain('Real content');
    expect(result[0].text).not.toContain('junk');
  });

  it.each(['lane_busy', 'owner_queue_full'] as const)(
    'answers busy when the html reader turns a page away as %s',
    async (reason) => {
      readSpy.mockRejectedValueOnce(new ConversionQueueRefusedError(reason, 0));
      const attachment: ChatAttachment = {
        mimeType: ZIP_MIME,
        data: notionZip({
          'Page abc.html': '<html><body><p>Page</p></body></html>',
        }),
        fileName: 'export.zip',
      };

      await expect(
        extractAttachmentText([attachment], OWNER)
      ).rejects.toBeInstanceOf(ChatAttachmentBusyError);
    }
  );

  it('reads a page under the user who sent it', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'Page abc.html': '<html><body><p>Page</p></body></html>',
      }),
      fileName: 'export.zip',
    };

    await extractAttachmentText([attachment], OWNER);

    expect(readSpy).toHaveBeenCalledWith(
      'attachmentText',
      expect.any(String),
      `user:${OWNER}`
    );
  });

  it('refuses a page whose off-thread read is refused', async () => {
    readSpy.mockRejectedValueOnce(new HtmlNestedTooDeeplyError());
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'Page abc.html': '<html><body><p>Slow page</p></body></html>',
      }),
      fileName: 'export.zip',
    };

    await expect(
      extractAttachmentText([attachment], OWNER)
    ).rejects.toBeInstanceOf(ChatAttachmentNestedTooDeeplyError);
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

    const result = await extractAttachmentText([attachment], OWNER);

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

    const result = await extractAttachmentText([attachment], OWNER);

    expect(result[0].text.startsWith('big page aaa')).toBe(true);
    expect(result[0].text.length).toBe(
      MAX_TEXT_PER_FILE + '\n[…truncated]'.length
    );
  });

  it('reads only a bounded prefix of a large html entry', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'big.html': `<p>big page ${'a'.repeat(5 * 1024 * 1024)}</p>`,
      }),
      fileName: 'export.zip',
    };

    await extractAttachmentText([attachment], OWNER);

    expect(parsedHtml().map((html) => html.length)).toEqual([
      MAX_ZIP_ENTRY_PARSE_CHARS,
    ]);
  });

  it('reads a whole-character prefix of an html entry of multi-byte text', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({
        'big.html': `<p>${'€😀'.repeat(MAX_ZIP_ENTRY_PARSE_CHARS)}</p>`,
      }),
      fileName: 'export.zip',
    };

    await extractAttachmentText([attachment], OWNER);

    expect(parsedHtml()[0]).toBe(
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

    const result = await extractAttachmentText([attachment], OWNER);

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

    const result = await extractAttachmentText([attachment], OWNER);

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

    const result = await extractAttachmentText([attachment], OWNER);

    expect(result[0].text).toBe('notes after the photo');
  });

  it('reads only the first of stored zip entries that share their bytes, though they declare an inflated size of 0', async () => {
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

    const result = await extractAttachmentText([attachment], OWNER);

    expect(result[0].text).toBe('page');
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

    const result = await extractAttachmentText([attachment], OWNER);

    expect(result).toEqual([]);
  });

  it('drops spaces and tabs before line ends in .docx text', async () => {
    runTask.mockResolvedValue('<p>first line \t\nsecond line  \nthird</p>');
    const result = await extractAttachmentText([docxAttachment()], OWNER);

    expect(result[0].text.split('\n').filter((line) => line !== '')).toEqual([
      'first line',
      'second line',
      'third',
    ]);
  });

  it('converts a .docx in the conversion child, in the chat lane of its owner, under the chat limits', async () => {
    runTask.mockResolvedValue('<p>Docx body text</p>');
    const attachment = docxAttachment();

    const result = await extractAttachmentText([attachment], OWNER);

    expect(runTask.mock.calls).toEqual([
      [
        {
          type: 'docx-html',
          data: attachment.data,
          maxHtmlChars: MAX_REQUEST_PARSE_CHARS,
        },
        undefined,
        { kind: 'chat-docx', owner: String(OWNER) },
        CHAT_DOCX_RUN_LIMIT_MS,
      ],
    ]);
    expect(result).toEqual([
      { fileName: 'essay.docx', text: 'Docx body text' },
    ]);
  });

  it('parses no more of the HTML the child returned than the request parse cap', async () => {
    runTask.mockResolvedValue(
      `<p>${'a'.repeat(MAX_REQUEST_PARSE_CHARS)}past the cap</p>`
    );

    const result = await extractAttachmentText([docxAttachment()], OWNER);

    expect(parsedHtml()).toHaveLength(1);
    expect(parsedHtml()[0]).toHaveLength(MAX_REQUEST_PARSE_CHARS);
    expect(result[0].text).not.toContain('past the cap');
  });

  it.each([
    [
      'its child was killed',
      'crashed',
      ChatAttachmentUnreadableError,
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
      ChatAttachmentUnreadableError,
      () => new ConversionTimedOutError(CHAT_DOCX_RUN_LIMIT_MS),
    ],
    [
      'it waited past the queue limit',
      'queue_wait',
      ChatAttachmentBusyError,
      () => new ConversionQueueRefusedError('queue_wait', 60_000),
    ],
    [
      'its owner already had a chat Word task running and one waiting',
      'owner_queue_full',
      ChatAttachmentBusyError,
      () => new ConversionQueueRefusedError('owner_queue_full', 0),
    ],
    [
      'the converter failed inside the child',
      'failed',
      ChatAttachmentUnreadableError,
      () =>
        rebuildTaskError({
          name: 'Error',
          message: 'docx_parse_failed: detail from inside the document',
        }),
    ],
  ])(
    'refuses the message with a clean error when the Word conversion failed because %s',
    async (_case, reason, expectedError, failure) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      runTask.mockRejectedValueOnce(failure());

      await expect(
        extractAttachmentText([docxAttachment()], OWNER)
      ).rejects.toBeInstanceOf(expectedError);
      expect(warn).toHaveBeenCalledWith(
        '[chat] could not read a docx attachment in the conversion child',
        {
          reason,
          outcome:
            expectedError === ChatAttachmentBusyError ? 'busy' : 'unreadable',
        }
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(
        'detail from inside the document'
      );
    }
  );

  it('passes a shutdown through as it is, not as an unreadable attachment', async () => {
    const shutdown = createWorkerTerminationError();
    runTask.mockRejectedValueOnce(shutdown);

    await expect(extractAttachmentText([docxAttachment()], OWNER)).rejects.toBe(
      shutdown
    );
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
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip({ 'page.html': html }),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment], OWNER);

    expect(result[0].text).toBe(expected);
  });

  it('stops parsing entries of one zip once the request parse budget is spent', async () => {
    const attachment: ChatAttachment = {
      mimeType: ZIP_MIME,
      data: notionZip(parseHeavyPages(ENTRIES_PER_REQUEST_BUDGET + 1)),
      fileName: 'export.zip',
    };

    const result = await extractAttachmentText([attachment], OWNER);

    expect(parsedHtml()).toHaveLength(ENTRIES_PER_REQUEST_BUDGET);
    expect(result[0].text).toContain(`page ${ENTRIES_PER_REQUEST_BUDGET}`);
    expect(result[0].text).not.toContain(
      `page ${ENTRIES_PER_REQUEST_BUDGET + 1}`
    );
  });

  it('does not parse a later zip once the request parse budget is spent', async () => {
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
    ];

    const result = await extractAttachmentText(attachments, OWNER);

    expect(result.map((file) => file.fileName)).toEqual(['first.zip']);
    expect(parsedHtml()).toHaveLength(ENTRIES_PER_REQUEST_BUDGET);
  });

  it('does not convert a Word attachment once the request parse budget is spent', async () => {
    runTask.mockResolvedValue('<p>Docx body text</p>');
    const attachments: ChatAttachment[] = [
      {
        mimeType: ZIP_MIME,
        data: notionZip(parseHeavyPages(ENTRIES_PER_REQUEST_BUDGET)),
        fileName: 'first.zip',
      },
      docxAttachment(),
    ];

    const result = await extractAttachmentText(attachments, OWNER);

    expect(runTask).not.toHaveBeenCalled();
    expect(result.map((file) => file.fileName)).toEqual(['first.zip']);
  });

  it('parses no more HTML across several Word attachments than the request parse budget', async () => {
    runTask.mockResolvedValue(`<p>${'w'.repeat(MAX_REQUEST_PARSE_CHARS)}</p>`);

    await extractAttachmentText(
      [docxAttachment(), docxAttachment(), docxAttachment()],
      OWNER
    );

    const parsedChars = parsedHtml().reduce(
      (sum, html) => sum + html.length,
      0
    );
    expect(parsedChars).toBe(MAX_REQUEST_PARSE_CHARS);
    expect(runTask).toHaveBeenCalledTimes(1);
  });

  it('asks the child for no more HTML than the request parse budget has left', async () => {
    const firstHtml = '<p>first</p>';
    runTask
      .mockResolvedValueOnce(firstHtml)
      .mockResolvedValueOnce('<p>second</p>');

    await extractAttachmentText([docxAttachment(), docxAttachment()], OWNER);

    expect(
      runTask.mock.calls.map(
        ([payload]) => (payload as { maxHtmlChars: number }).maxHtmlChars
      )
    ).toEqual([
      MAX_REQUEST_PARSE_CHARS,
      MAX_REQUEST_PARSE_CHARS - firstHtml.length,
    ]);
  });

  it('still converts a Word attachment after zip entries spent the inflated budget', async () => {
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

    const result = await extractAttachmentText(attachments, OWNER);

    expect(runTask).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      { fileName: 'first.zip', text: 'first export' },
      { fileName: 'essay.docx', text: 'Docx body text' },
    ]);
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

    const result = await extractAttachmentText(attachments, OWNER);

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

    const result = await extractAttachmentText(attachments, OWNER);

    expect(result).toEqual([]);
  });

  it('truncates a single file over the per-file cap with a marker', async () => {
    const big = 'x'.repeat(MAX_TEXT_PER_FILE + 5_000);
    const attachment: ChatAttachment = {
      mimeType: PLAIN_TEXT_MIME,
      data: Buffer.from(big, 'utf8'),
      fileName: 'big.txt',
    };

    const result = await extractAttachmentText([attachment], OWNER);

    expect(result[0].text.length).toBeLessThanOrEqual(MAX_TEXT_PER_FILE + 20);
    expect(result[0].text).toContain('truncated');
  });

  it('reserves space for the fifth file and counts truncation markers in the total', async () => {
    const sources = Array.from({ length: 5 }, (_, i) => ({
      mimeType: PLAIN_TEXT_MIME,
      fileName: i + '.txt',
      data: Buffer.from(i === 4 ? 'z' : 'x'.repeat(50_000)),
    }));
    const result = await extractAttachmentText(sources, OWNER);
    expect(result).toHaveLength(5);
    expect(result[4].text).toBe('z');
    expect(
      result.reduce((size, source) => size + source.text.length, 0)
    ).toBeLessThanOrEqual(200_000);
  });

  it.each([
    [50_000, 1, 1, 1, 1],
    [1, 1, 1, 1, 50_000],
    [50_000, 50_000, 49_999, 50_001],
    [37_497, 37_500, 37_500, 37_500, 50_001],
  ])(
    'shares text space after counting smaller files (%s first)',
    async (...lengths) => {
      const sources = lengths.map((size, i) => ({
        mimeType: PLAIN_TEXT_MIME,
        fileName: i + '.txt',
        data: Buffer.from('x'.repeat(size)),
      }));
      const result = await extractAttachmentText(sources, OWNER);
      expect(result.map((item) => item.fileName)).toEqual(
        sources.map((item) => item.fileName)
      );
      const used = result.reduce((sum, item) => sum + item.text.length, 0);
      expect(used).toBeLessThanOrEqual(200_000);
      if (lengths.includes(1))
        expect(result.map((item) => item.text.length)).toEqual(lengths);
    }
  );

  it('drops empty extractions', async () => {
    const attachment: ChatAttachment = {
      mimeType: PLAIN_TEXT_MIME,
      data: Buffer.from('   \n  ', 'utf8'),
      fileName: 'blank.txt',
    };

    const result = await extractAttachmentText([attachment], OWNER);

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
