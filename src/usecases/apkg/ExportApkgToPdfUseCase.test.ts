import { vi, type Mocked } from 'vitest';
import ExportApkgToPdfUseCase, {
  CardLimitExceededError,
} from './ExportApkgToPdfUseCase';
import ApkgPreviewService from '../../services/ApkgPreviewService/ApkgPreviewService';
import PdfRenderService, {
  PdfRenderCrashedError,
} from '../../services/PdfRenderService';
import {
  RenderedCard,
  PreviewMeta,
} from '../../services/ApkgPreviewService/types';
import { ParsedApkg } from '../../services/ApkgPreviewService/ApkgPreviewService';

function makeCard(id: number): RenderedCard {
  return {
    id,
    ord: 0,
    templateName: 'Basic',
    deckName: 'Test Deck',
    deckPath: ['Test Deck'],
    noteTypeName: 'Basic',
    css: '.card { color: black; }',
    front: `<p>Question ${id}</p>`,
    back: `<p>Answer ${id}</p>`,
  };
}

function makeParsed(cardCount: number): ParsedApkg {
  return {
    collection: {
      noteTypes: new Map(),
      notes: new Map(),
      decks: new Map([[1, { id: 1, name: 'Test Deck' }]]),
      cards: Array.from({ length: cardCount }, (_, i) => ({
        id: i + 1,
        nid: i + 1,
        did: 1,
        ord: 0,
      })),
    },
    mediaMap: new Map(),
    mediaEntries: new Map(),
    parsedAt: Date.now(),
  };
}

function makeMeta(totalCards: number): PreviewMeta {
  return {
    totalCards,
    decks: [
      {
        id: 1,
        fullName: 'Test Deck',
        path: ['Test Deck'],
        cardCount: totalCards,
      },
    ],
  };
}

describe('ExportApkgToPdfUseCase', () => {
  let previewService: Mocked<ApkgPreviewService>;
  let pdfRenderService: Mocked<PdfRenderService>;
  let useCase: ExportApkgToPdfUseCase;

  beforeEach(() => {
    previewService = {
      parse: vi.fn(),
      getMeta: vi.fn(),
      getCardsPage: vi.fn(),
      getMediaEntry: vi.fn(),
    } as unknown as Mocked<ApkgPreviewService>;

    pdfRenderService = {
      renderDocument: vi.fn(),
      renderPreviewImage: vi.fn(),
    } as unknown as Mocked<PdfRenderService>;

    useCase = new ExportApkgToPdfUseCase(previewService, pdfRenderService);
  });

  it('produces a PDF buffer for a valid apkg', async () => {
    const parsed = makeParsed(3);
    const cards = [makeCard(1), makeCard(2), makeCard(3)];
    const pdfBuffer = Buffer.from('%PDF-fake');

    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(3));
    previewService.getCardsPage.mockReturnValueOnce({
      cards,
      nextCursor: null,
      total: 3,
    });
    pdfRenderService.renderDocument.mockResolvedValue(pdfBuffer);

    const result = await useCase.execute(Buffer.from('fake-apkg'));

    expect(result.pdf).toBe(pdfBuffer);
    expect(result.deckName).toBe('Test Deck');
    expect(result.cardCount).toBe(3);
    expect(pdfRenderService.renderDocument).toHaveBeenCalledTimes(1);
    const htmlArg = pdfRenderService.renderDocument.mock.calls[0][0].html;
    expect(htmlArg).toContain('Question 1');
    expect(htmlArg).toContain('Answer 3');
  });

  it('throws CardLimitExceededError for decks over 1000 cards', async () => {
    const parsed = makeParsed(1001);
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1001));

    await expect(useCase.execute(Buffer.from('fake-apkg'))).rejects.toThrow(
      CardLimitExceededError
    );
    await expect(useCase.execute(Buffer.from('fake-apkg'))).rejects.toThrow(
      /1001 cards/
    );
    expect(pdfRenderService.renderDocument).not.toHaveBeenCalled();
  });

  it('handles missing media gracefully', async () => {
    const parsed = makeParsed(1);
    const cardWithMissingImage = makeCard(1);
    cardWithMissingImage.front = '<p>Q</p><img src="missing.png" />';
    cardWithMissingImage.back = '<p>A</p>';

    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [cardWithMissingImage],
      nextCursor: null,
      total: 1,
    });
    pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

    const result = await useCase.execute(Buffer.from('fake-apkg'));

    expect(result.pdf).toEqual(Buffer.from('%PDF'));
    const htmlArg = pdfRenderService.renderDocument.mock.calls[0][0].html;
    expect(htmlArg).not.toContain('missing.png');
  });

  it('replaces sound tokens with italic text', async () => {
    const parsed = makeParsed(1);
    const cardWithAudio = makeCard(1);
    cardWithAudio.front = '<p>Listen: [sound:word.mp3]</p>';

    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [cardWithAudio],
      nextCursor: null,
      total: 1,
    });
    pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

    await useCase.execute(Buffer.from('fake-apkg'));

    const htmlArg = pdfRenderService.renderDocument.mock.calls[0][0].html;
    expect(htmlArg).toContain('<em>[audio: word.mp3]</em>');
    expect(htmlArg).not.toContain('[sound:');
  });

  async function printedHtmlForFront(front: string): Promise<string> {
    const card = makeCard(1);
    card.front = front;
    previewService.parse.mockResolvedValue(makeParsed(1));
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [card],
      nextCursor: null,
      total: 1,
    });
    pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

    await useCase.execute(Buffer.from('fake-apkg'));

    return pdfRenderService.renderDocument.mock.calls[0][0].html;
  }

  async function printedHtmlForCard(
    front: string,
    back: string
  ): Promise<string> {
    const card = makeCard(1);
    card.front = front;
    card.back = back;
    previewService.parse.mockResolvedValue(makeParsed(1));
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [card],
      nextCursor: null,
      total: 1,
    });
    pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

    await useCase.execute(Buffer.from('fake-apkg'));

    return pdfRenderService.renderDocument.mock.calls[0][0].html;
  }

  it.each([
    ['<img src="a.png">', '<img src="a.png">', true],
    ['<img src="a.png">', '<img src="b.png">', false],
    ['<IMG alt="x" SRC="a.png"/>', '<img src="a.png" >', true],
    [
      '<img src="a.png"><img src="b.png">',
      '<img src="a.png"><img src="b.png">',
      true,
    ],
    [
      '<img src="a.png"><img src="b.png">',
      '<img src="a.png"><img src="c.png">',
      false,
    ],
    ["<img src='a.png'>", "<img src='b.png'>", true],
    ['<img src=a.png>', '<img src=b.png>', true],
    ['<img src="a>b.png">', '<img src="a>c.png">', false],
    ['<img alt=x>Q', '<img alt=y>Q', true],
    ['Q <img src="a.png"', 'Q <img src="b.png"', false],
    ['a <> b', 'a <> b', true],
    ['a <> b', 'a b', false],
    ['<<b>Q', 'Q', true],
  ])(
    'compares the front %j with the back copy %j (trimmed: %s)',
    async (front, backCopy, trimmed) => {
      const htmlArg = await printedHtmlForCard(
        front,
        `${backCopy}<hr id=answer>Answer`
      );

      expect(htmlArg.includes('<hr id=answer>')).toBe(!trimmed);
    }
  );

  it('compares a front of unclosed img tags in linear time', async () => {
    const hostileField = '<img'.repeat(40_000);

    const started = performance.now();
    const htmlArg = await printedHtmlForCard(
      hostileField,
      `${hostileField}<hr id=answer>Answer`
    );
    const elapsedMs = performance.now() - started;

    expect(htmlArg).not.toContain('<hr id=answer>');
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it('compares a front of unclosed img sources in linear time', async () => {
    const hostileField = '<img src=""'.repeat(15_000);

    const started = performance.now();
    const htmlArg = await printedHtmlForCard(
      hostileField,
      `${hostileField}<hr id=answer>Answer`
    );
    const elapsedMs = performance.now() - started;

    expect(htmlArg).not.toContain('<hr id=answer>');
    expect(elapsedMs).toBeLessThan(1_000);
  });

  function printedBackCell(html: string): string {
    const cells = html.split('<div class="card-content deck-css-0">');
    return cells[2].slice(0, cells[2].lastIndexOf('</div></td>'));
  }

  it.each([
    ['Q', 'Q<hr id=answer>Answer', 'Answer'],
    ['Q', 'Q\n<hr id="answer">\nAnswer', '\nAnswer'],
    ['Q', 'Q<HR ID=answer>Answer', 'Answer'],
    ['Q', 'Q<hr/>Answer', 'Answer'],
    ['Q', 'Q<hr>Answer', 'Answer'],
    ['Q', 'Q<hr\nid=answer\n>Answer', 'Answer'],
    ['Q', 'Q<hr id=answer>A<hr>B', 'A<hr>B'],
    ['Q', 'Q<hra>x<hr id=answer>Answer', 'Q<hra>x<hr id=answer>Answer'],
    ['Q', 'Q<hra>x<hr>Answer', 'Q<hra>x<hr>Answer'],
    ['Q<hra>x', 'Q<hra>x<hr>Answer', 'Answer'],
    ['Q', 'Q<hr id=answer', 'Q<hr id=answer'],
    ['Q', 'Q<hr<hr>Answer', 'Answer'],
    ['Q', 'Other<hr id=answer>Answer', 'Other<hr id=answer>Answer'],
    ['Q', 'Answer only', 'Answer only'],
  ])(
    'prints the answer side of front %j and back %j as %j',
    async (front, back, expected) => {
      const htmlArg = await printedHtmlForCard(front, back);

      expect(printedBackCell(htmlArg)).toBe(expected);
    }
  );

  it('finds the answer rule of a back of unclosed hr tags in linear time', async () => {
    const hostileField = '<hr'.repeat(100_000);

    const started = performance.now();
    const htmlArg = await printedHtmlForCard('Q', hostileField);
    const elapsedMs = performance.now() - started;

    expect(printedBackCell(htmlArg)).toBe(hostileField);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it('prints a field of unclosed sound tags in linear time', async () => {
    const hostileField = '[sound:'.repeat(40_000);

    const started = performance.now();
    const htmlArg = await printedHtmlForFront(hostileField);
    const elapsedMs = performance.now() - started;

    expect(htmlArg).toContain(hostileField);
    expect(elapsedMs).toBeLessThan(1_000);
  });

  it.each([
    [
      '[sound:a.mp3] [sound: b&c.mp3 ]',
      '<em>[audio: a.mp3]</em> <em>[audio: b&amp;c.mp3]</em>',
    ],
    ['Q [sound:] tail', 'Q [sound:] tail'],
    ['Q [sound:[sound:a.mp3]', 'Q <em>[audio: [sound:a.mp3]</em>'],
    ['Q [sound:a.mp3', 'Q [sound:a.mp3'],
  ])('prints the sound tags in %j', async (front, expected) => {
    const htmlArg = await printedHtmlForFront(front);

    expect(htmlArg).toContain(expected);
  });

  it('hands media to the renderer as files instead of inlining base64', async () => {
    const parsed = makeParsed(2);
    parsed.mediaMap.set('photo.png', '0');
    parsed.mediaEntries.set('0', Buffer.from('fake-png-data'));

    const first = makeCard(1);
    first.front = '<img src="photo.png" />';
    const second = makeCard(2);
    second.front = '<img src="photo.png" />';

    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(2));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [first, second],
      nextCursor: null,
      total: 2,
    });
    pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

    await useCase.execute(Buffer.from('fake-apkg'));

    const doc = pdfRenderService.renderDocument.mock.calls[0][0];
    expect(doc.html).not.toContain('base64');
    expect(doc.html.match(/src="media-0\.png"/g)).toHaveLength(2);
    expect(doc.assets).toEqual(
      new Map([['media-0.png', Buffer.from('fake-png-data')]])
    );
  });

  it('turns a deck too big to hold as one HTML string into PdfRenderCrashedError', async () => {
    const parsed = makeParsed(1);
    const card = makeCard(1);
    Object.defineProperty(card, 'css', {
      get() {
        throw new RangeError('Invalid string length');
      },
    });
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [card],
      nextCursor: null,
      total: 1,
    });

    await expect(
      useCase.execute(Buffer.from('fake-apkg'))
    ).rejects.toBeInstanceOf(PdfRenderCrashedError);
    expect(pdfRenderService.renderDocument).not.toHaveBeenCalled();
  });

  it('tags a render crash with the card count for failure analytics', async () => {
    const parsed = makeParsed(3);
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(3));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [makeCard(1), makeCard(2), makeCard(3)],
      nextCursor: null,
      total: 3,
    });
    pdfRenderService.renderDocument.mockRejectedValue(
      new PdfRenderCrashedError()
    );

    await expect(
      useCase.execute(Buffer.from('fake-apkg'))
    ).rejects.toMatchObject({ name: 'PdfRenderCrashedError', cardCount: 3 });
  });

  it('uses white background by default', async () => {
    const parsed = makeParsed(1);
    const cards = [makeCard(1)];
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards,
      nextCursor: null,
      total: 1,
    });
    pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

    await useCase.execute(Buffer.from('fake-apkg'));

    const htmlArg: string =
      pdfRenderService.renderDocument.mock.calls[0][0].html;
    expect(htmlArg).toContain('background:#ffffff');
  });

  it('applies custom backgroundColor to the generated HTML body', async () => {
    const parsed = makeParsed(1);
    const cards = [makeCard(1)];
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards,
      nextCursor: null,
      total: 1,
    });
    pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

    await useCase.execute(Buffer.from('fake-apkg'), false, {
      backgroundColor: '#1a2b3c',
      paperSize: 'A4',
      orientation: 'portrait',
      margins: 'normal',
    });

    const htmlArg: string =
      pdfRenderService.renderDocument.mock.calls[0][0].html;
    expect(htmlArg).toContain('background:#1a2b3c');
  });

  it('forwards print options to pdfRenderService.renderDocument', async () => {
    const parsed = makeParsed(1);
    const cards = [makeCard(1)];
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards,
      nextCursor: null,
      total: 1,
    });
    pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

    const options = {
      backgroundColor: '#ffffff',
      paperSize: 'Letter' as const,
      orientation: 'landscape' as const,
      margins: 'wide' as const,
    };
    await useCase.execute(Buffer.from('fake-apkg'), false, options);

    expect(pdfRenderService.renderDocument).toHaveBeenCalledWith(
      expect.objectContaining({ html: expect.any(String) }),
      options
    );
  });

  it('uses a unique cache key per export so a frozen clock cannot cross decks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-21T00:00:00.000Z'));
    try {
      previewService.parse.mockResolvedValue(makeParsed(1));
      previewService.getMeta.mockReturnValue(makeMeta(1));
      previewService.getCardsPage.mockReturnValue({
        cards: [makeCard(1)],
        nextCursor: null,
        total: 1,
      });
      pdfRenderService.renderDocument.mockResolvedValue(Buffer.from('%PDF'));

      await useCase.execute(Buffer.from('deck-a'));
      await useCase.execute(Buffer.from('deck-b'));

      const keyA = previewService.parse.mock.calls[0][0];
      const keyB = previewService.parse.mock.calls[1][0];
      expect(keyA).not.toBe(keyB);
      expect(keyA).toMatch(/^pdf-export:/);
      expect(keyB).toMatch(/^pdf-export:/);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ExportApkgToPdfUseCase print preview, parse then render', () => {
  let previewService: Mocked<ApkgPreviewService>;
  let pdfRenderService: Mocked<PdfRenderService>;
  let useCase: ExportApkgToPdfUseCase;

  beforeEach(() => {
    previewService = {
      parse: vi.fn(),
      getMeta: vi.fn(),
      getCardsPage: vi.fn(),
      getMediaEntry: vi.fn(),
    } as unknown as Mocked<ApkgPreviewService>;

    pdfRenderService = {
      renderDocument: vi.fn(),
      renderPreviewImage: vi.fn(),
    } as unknown as Mocked<PdfRenderService>;

    useCase = new ExportApkgToPdfUseCase(previewService, pdfRenderService);
  });

  async function previewOf(
    bytes: Buffer,
    options?: Parameters<ExportApkgToPdfUseCase['previewParsed']>[1]
  ) {
    return useCase.previewParsed(
      await useCase.parseForPreview(bytes),
      options,
      3
    );
  }

  it('renders the first 3 cards as a PNG without a card limit check', async () => {
    const parsed = makeParsed(1873);
    const image = Buffer.from('fake-png');
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1873));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [makeCard(1), makeCard(2), makeCard(3)],
      nextCursor: 3,
      total: 1873,
    });
    pdfRenderService.renderPreviewImage.mockResolvedValue(image);

    const result = await previewOf(Buffer.from('fake-apkg'));

    expect(result.image).toBe(image);
    expect(result.totalCards).toBe(1873);
    expect(result.previewedCards).toBe(3);
    expect(previewService.getCardsPage).toHaveBeenCalledWith(
      parsed,
      0,
      3,
      '',
      null,
      { print: true }
    );
    expect(pdfRenderService.renderPreviewImage).toHaveBeenCalledTimes(1);
    expect(pdfRenderService.renderDocument).not.toHaveBeenCalled();
  });

  it.each([
    ['a FrontSide copy and answer rule', 'Q<hr id=answer>Answer', true],
    ['unclosed hr tags', '<hr'.repeat(100_000), false],
  ])(
    'previews a back of %s in linear time (trimmed: %s)',
    async (_shape, back, trimmed) => {
      const card = makeCard(1);
      card.front = 'Q';
      card.back = back;
      previewService.parse.mockResolvedValue(makeParsed(1));
      previewService.getMeta.mockReturnValue(makeMeta(1));
      previewService.getCardsPage.mockReturnValueOnce({
        cards: [card],
        nextCursor: null,
        total: 1,
      });
      pdfRenderService.renderPreviewImage.mockResolvedValue(
        Buffer.from('fake-png')
      );

      const started = performance.now();
      await previewOf(Buffer.from('fake-apkg'));
      const elapsedMs = performance.now() - started;

      const html: string =
        pdfRenderService.renderPreviewImage.mock.calls[0][0].html;
      const backCell = html.split('<div class="card-content deck-css-0">')[2];
      expect(backCell.startsWith(trimmed ? 'Answer</div>' : back)).toBe(true);
      expect(elapsedMs).toBeLessThan(1_000);
    }
  );

  it('previews every card when the deck has fewer than the limit', async () => {
    const parsed = makeParsed(2);
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(2));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [makeCard(1), makeCard(2)],
      nextCursor: null,
      total: 2,
    });
    pdfRenderService.renderPreviewImage.mockResolvedValue(Buffer.from('png'));

    const result = await previewOf(Buffer.from('fake-apkg'));

    expect(result.totalCards).toBe(2);
    expect(result.previewedCards).toBe(2);
  });

  it('returns a null image and zero counts for an empty deck without rendering', async () => {
    const parsed = makeParsed(0);
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue({ totalCards: 0, decks: [] });

    const result = await previewOf(Buffer.from('fake-apkg'));

    expect(result.image).toBeNull();
    expect(result.totalCards).toBe(0);
    expect(result.previewedCards).toBe(0);
    expect(pdfRenderService.renderPreviewImage).not.toHaveBeenCalled();
  });

  it('forwards the pdf options to renderPreviewImage', async () => {
    const parsed = makeParsed(1);
    previewService.parse.mockResolvedValue(parsed);
    previewService.getMeta.mockReturnValue(makeMeta(1));
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [makeCard(1)],
      nextCursor: null,
      total: 1,
    });
    pdfRenderService.renderPreviewImage.mockResolvedValue(Buffer.from('png'));

    const options = {
      backgroundColor: '#1a2b3c',
      paperSize: 'Letter' as const,
      orientation: 'landscape' as const,
      margins: 'wide' as const,
    };
    await previewOf(Buffer.from('fake-apkg'), options);

    const [doc, forwarded] = pdfRenderService.renderPreviewImage.mock.calls[0];
    expect(doc.html).toContain('background:#1a2b3c');
    expect(forwarded).toEqual(options);
  });

  it('uses a unique cache key per preview so a frozen clock cannot cross decks', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-21T00:00:00.000Z'));
    try {
      previewService.parse
        .mockResolvedValueOnce(makeParsed(1))
        .mockResolvedValueOnce(makeParsed(2));
      previewService.getMeta
        .mockReturnValueOnce(makeMeta(1))
        .mockReturnValueOnce(makeMeta(2));
      previewService.getCardsPage
        .mockReturnValueOnce({
          cards: [makeCard(1)],
          nextCursor: null,
          total: 1,
        })
        .mockReturnValueOnce({
          cards: [makeCard(2), makeCard(3)],
          nextCursor: null,
          total: 2,
        });
      pdfRenderService.renderPreviewImage.mockResolvedValue(Buffer.from('png'));

      const first = await previewOf(Buffer.from('deck-a'));
      const second = await previewOf(Buffer.from('deck-b'));

      const keyA = previewService.parse.mock.calls[0][0];
      const keyB = previewService.parse.mock.calls[1][0];
      expect(keyA).not.toBe(keyB);
      expect(keyA).toMatch(/^pdf-preview:/);
      expect(keyB).toMatch(/^pdf-preview:/);
      expect(first.previewedCards).toBe(1);
      expect(second.previewedCards).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
