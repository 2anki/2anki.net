import { describe, it, expect, vi, type MockedFunction } from 'vitest';
import * as cheerio from 'cheerio';
import * as htmlRead from '../htmlRead/readHtmlOffThread';
import { HtmlNestedTooDeeplyError } from '../parser/htmlTooLargeToParse';
import { ConversionQueueRefusedError } from '../workerTermination';
import { AI_PREVIEW_MAX_INPUT_CHARS } from '../claude/aiPreview';
import {
  AI_PREVIEW_MAX_PAGES,
  extractPreviewText,
  isAiPreviewExtractable,
} from './extractPreviewText';
import {
  pageNestedTooDeeply,
  pageOverTagWork,
  pageOverTagWorkInEndTags,
  pageUnderTagWork,
} from '../../test/fakes/nestedHtml';

vi.mock('../htmlRead/readHtmlOffThread', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../htmlRead/readHtmlOffThread')>();
  return { ...actual, readHtmlOffThread: vi.fn(actual.readHtmlOffThread) };
});

const OWNER = 'ip:visitor';

const readSpy = htmlRead.readHtmlOffThread as MockedFunction<
  typeof htmlRead.readHtmlOffThread
>;

function pdfResult(pageTexts: string[]) {
  return {
    pages: pageTexts.map((text) => ({ text, imagePaintCount: 0 })),
    pageCount: pageTexts.length,
    avgCharsPerPage: 100,
    isDrmLocked: false,
    needsCredential: false,
    coloredTextPageCount: 0,
  };
}

describe('isAiPreviewExtractable', () => {
  it('accepts pdf and text-like files, rejects the rest', () => {
    expect(isAiPreviewExtractable('notes.pdf')).toBe(true);
    expect(isAiPreviewExtractable('notes.html')).toBe(true);
    expect(isAiPreviewExtractable('notes.md')).toBe(true);
    expect(isAiPreviewExtractable('notes.txt')).toBe(true);
    expect(isAiPreviewExtractable('cards.csv')).toBe(true);
    expect(isAiPreviewExtractable('slides.pptx')).toBe(false);
    expect(isAiPreviewExtractable('export.zip')).toBe(false);
    expect(isAiPreviewExtractable('photo.png')).toBe(false);
  });
});

describe('extractPreviewText', () => {
  it('reads only the first pages of a pdf', async () => {
    const pages = Array.from({ length: 12 }, (_, i) => `page ${i} text`);
    const text = await extractPreviewText(
      'deck.pdf',
      Buffer.from('%PDF'),
      OWNER,
      {
        extractPdf: async () => pdfResult(pages),
      }
    );
    expect(text).toContain('page 0 text');
    expect(text).toContain(`page ${AI_PREVIEW_MAX_PAGES - 1} text`);
    expect(text).not.toContain(`page ${AI_PREVIEW_MAX_PAGES} text`);
  });

  it('caps the extracted text at the input bound for a huge file', async () => {
    const giant = 'B'.repeat(5_000_000);
    const text = await extractPreviewText(
      'big.pdf',
      Buffer.from('%PDF'),
      OWNER,
      {
        extractPdf: async () => pdfResult([giant]),
      }
    );
    expect(text?.length).toBe(AI_PREVIEW_MAX_INPUT_CHARS);
  });

  it('returns null for a drm-locked pdf', async () => {
    const text = await extractPreviewText(
      'locked.pdf',
      Buffer.from('%PDF'),
      OWNER,
      {
        extractPdf: async () => ({ ...pdfResult(['x']), isDrmLocked: true }),
      }
    );
    expect(text).toBeNull();
  });

  it('strips html tags to plain text', async () => {
    const html =
      '<html><head><style>p{}</style></head><body><h1>Title</h1><p>Body text</p></body></html>';
    const text = await extractPreviewText(
      'notes.html',
      Buffer.from(html),
      OWNER
    );
    expect(text).toContain('Title');
    expect(text).toContain('Body text');
    expect(text).not.toContain('<h1>');
    expect(text).not.toContain('p{}');
  });

  it('reads markdown and plain text verbatim', async () => {
    const md = '# Heading\n\nSome notes here';
    const text = await extractPreviewText('notes.md', Buffer.from(md), OWNER);
    expect(text).toBe(md);
  });

  it('returns null for an unsupported file type', async () => {
    const text = await extractPreviewText(
      'slides.pptx',
      Buffer.from('x'),
      OWNER
    );
    expect(text).toBeNull();
  });

  it('returns null for an empty file', async () => {
    const text = await extractPreviewText(
      'empty.txt',
      Buffer.from('   '),
      OWNER
    );
    expect(text).toBeNull();
  });
});

describe('extractPreviewText on UTF-16 behind a byte order mark', () => {
  const marked = (text: string) =>
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

  it.each(['notes.txt', 'cards.csv', 'cards.tsv', 'notes.md'])(
    'reads %s as the deck reads it',
    async (filename) => {
      expect(
        await extractPreviewText(
          filename,
          marked('Zelle,細胞\nкошка,cat\n'),
          OWNER
        )
      ).toBe('Zelle,細胞\nкошка,cat');
    }
  );

  it('reads the words of a .html', async () => {
    expect(
      await extractPreviewText(
        'page.html',
        marked('<html><body><p>Ελληνικά καρδιά</p></body></html>'),
        OWNER
      )
    ).toBe('Ελληνικά καρδιά');
  });

  it('reads a .htm, which the deck does not decode, as before', async () => {
    const bytes = marked('<p>hi</p>');
    const $ = cheerio.load(bytes.toString('utf-8'));

    expect(await extractPreviewText('page.htm', bytes, OWNER)).toBe(
      $.root().text().trim()
    );
  });

  it('reads a .txt it cannot decode whole as before', async () => {
    const bytes = Buffer.concat([marked('a,b\n'), Buffer.from([0x63])]);

    expect(await extractPreviewText('notes.txt', bytes, OWNER)).toBe(
      bytes.toString('utf-8').trim()
    );
  });
});

describe('extractPreviewText on an HTML page nested too deeply', () => {
  it('has nothing to preview', async () => {
    await expect(
      extractPreviewText(
        'notes.html',
        Buffer.from(pageNestedTooDeeply()),
        OWNER
      )
    ).resolves.toBeNull();
  });
});

describe('extractPreviewText on an HTML page over the tag work limit', () => {
  it.each([
    ['start tags', pageOverTagWork()],
    ['end tags that close nothing', pageOverTagWorkInEndTags()],
  ])('has nothing to preview when its %s pass it', async (_label, html) => {
    await expect(
      extractPreviewText('notes.html', Buffer.from(html), OWNER)
    ).resolves.toBeNull();
  });

  it('previews a deep page under it', async () => {
    await expect(
      extractPreviewText(
        'notes.html',
        Buffer.from(pageUnderTagWork('Mitochondria make ATP.')),
        OWNER
      )
    ).resolves.toContain('Mitochondria make ATP.');
  });
});

describe('extractPreviewText when the off-thread read fails', () => {
  const page = Buffer.from('<html><body><p>Body text</p></body></html>');

  it('has nothing to preview when the read is refused', async () => {
    readSpy.mockRejectedValueOnce(new HtmlNestedTooDeeplyError());

    await expect(
      extractPreviewText('notes.html', page, OWNER)
    ).resolves.toBeNull();
  });

  it('has nothing to preview when the read worker exits', async () => {
    readSpy.mockRejectedValueOnce(new Error('html read worker exited'));

    await expect(
      extractPreviewText('notes.html', page, OWNER)
    ).resolves.toBeNull();
  });
});

describe('extractPreviewText when the reader is busy', () => {
  it('reads the page under the owner it is given', async () => {
    readSpy.mockClear();
    await extractPreviewText('notes.html', Buffer.from('<p>Body</p>'), OWNER);

    expect(readSpy).toHaveBeenCalledWith(
      'previewText',
      expect.any(String),
      OWNER
    );
  });

  it.each(['lane_busy', 'owner_queue_full'] as const)(
    'has no preview when the read is refused as %s',
    async (reason) => {
      readSpy.mockRejectedValueOnce(new ConversionQueueRefusedError(reason, 0));

      await expect(
        extractPreviewText('notes.html', Buffer.from('<p>Body</p>'), OWNER)
      ).resolves.toBeNull();
    }
  );
});
