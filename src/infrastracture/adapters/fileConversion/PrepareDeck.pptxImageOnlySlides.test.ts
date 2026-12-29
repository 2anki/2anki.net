import { vi } from 'vitest';
import fs from 'node:fs';
import { strToU8, zipSync } from 'fflate';

const SLIDE_PNG = vi.hoisted(() =>
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
);
const pageImage = vi.hoisted(
  () => (page: number) =>
    Buffer.concat([SLIDE_PNG, Buffer.from(`page ${page}`)])
);

vi.mock('./ConvertPPTToPDF', () => ({
  convertPPTToPDF: vi.fn().mockResolvedValue(Buffer.from('%PDF-1.4 slides')),
}));

vi.mock('../../../lib/pdf/getPageCount', () => ({
  getPageCount: vi.fn().mockResolvedValue(2),
}));

vi.mock('../../../lib/pdf/convertPage', () => ({
  convertPage: vi.fn(async (pdfPath: string, pageNumber: number) => {
    const { writeFileSync } = await import('node:fs');
    const imagePath = `${pdfPath}-page${pageNumber}-${pageNumber}.png`;
    writeFileSync(imagePath, pageImage(pageNumber));
    return imagePath;
  }),
}));

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import getUniqueFileName from '../../../lib/misc/getUniqueFileName';
import { getPageCount } from '../../../lib/pdf/getPageCount';

const NAMESPACES =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

const picture =
  '<p:pic><p:nvPicPr><p:cNvPr id="5" name="Diagram"/></p:nvPicPr></p:pic>';

function textShape(placeholder: string, text: string): string {
  return `<p:sp><p:nvSpPr><p:nvPr>${placeholder}</p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
}

function slide(shapes: string[]): Uint8Array {
  return strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NAMESPACES}><p:cSld><p:spTree>${shapes.join('')}</p:spTree></p:cSld></p:sld>`
  );
}

const allPictureDeck = Buffer.from(
  zipSync({
    'ppt/slides/slide1.xml': slide([picture]),
    'ppt/slides/slide2.xml': slide([picture]),
    'ppt/slides/slide3.xml': slide([picture]),
    'ppt/slides/slide4.xml': slide([picture]),
  })
);

const deckWithOnePictureSlide = Buffer.from(
  zipSync({
    'ppt/slides/slide1.xml': slide([
      textShape('<p:ph type="title"/>', 'Mitosis'),
      textShape('<p:ph idx="1"/>', 'Prophase'),
    ]),
    'ppt/slides/slide2.xml': slide([picture]),
  })
);

function pageMedia(page: number): string {
  return `${getUniqueFileName(pageImage(page))}.png`;
}

function shownImages(html: string): number[] {
  return [...html.matchAll(/<img src="([^"]+)"/g)].map(
    ([, src]) => [1, 2, 3, 4].find((page) => src.endsWith(pageMedia(page))) ?? 0
  );
}

describe('PrepareDeck — .pptx slides with no text', () => {
  const workspaces: Workspace[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    process.env.SKIP_CREATE_DECK = 'true';
  });

  afterAll(() => {
    if (skipCreateDeck == null) {
      delete process.env.SKIP_CREATE_DECK;
    } else {
      process.env.SKIP_CREATE_DECK = skipCreateDeck;
    }
  });

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
    vi.mocked(getPageCount).mockResolvedValue(2);
  });

  async function cardsOf(deck: Buffer) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    try {
      const result = await PrepareDeck({
        name: 'lecture.pptx',
        files: [{ name: 'lecture.pptx', contents: deck }],
        settings: new CardOption(CardOption.LoadDefaultOptions()),
        noLimits: true,
        workspace,
      });
      return result?.deck.flatMap((parsed) => parsed.cards) ?? [];
    } finally {
      log.mockRestore();
      debug.mockRestore();
    }
  }

  it('pairs the slides of a deck with no text anywhere, one slide on the front and the next on the back', async () => {
    vi.mocked(getPageCount).mockResolvedValue(4);

    const cards = await cardsOf(allPictureDeck);

    expect(
      cards.map((card) => ({
        front: shownImages(card.name),
        back: shownImages(card.back),
      }))
    ).toEqual([
      { front: [1], back: [2] },
      { front: [3], back: [4] },
    ]);
  });

  it('gives a picture-only slide its own card with the slide on the front when other slides have text', async () => {
    const cards = await cardsOf(deckWithOnePictureSlide);

    expect(cards).toHaveLength(2);
    expect(shownImages(cards[1].name)).toEqual([2]);
    expect(cards[0].name).toContain('Mitosis');
  });
});
