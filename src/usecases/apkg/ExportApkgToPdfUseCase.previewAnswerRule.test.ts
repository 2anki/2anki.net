import { vi, type Mocked } from 'vitest';
import ExportApkgToPdfUseCase from './ExportApkgToPdfUseCase';
import ApkgPreviewService, {
  ParsedApkg,
} from '../../services/ApkgPreviewService/ApkgPreviewService';
import PdfRenderService from '../../services/PdfRenderService';
import { RenderedCard } from '../../services/ApkgPreviewService/types';

const BACK_CELL_OPENING = '<div class="card-content deck-css-0">';

function cardWithBack(back: string): RenderedCard {
  return {
    id: 1,
    ord: 0,
    templateName: 'Basic',
    deckName: 'Test Deck',
    deckPath: ['Test Deck'],
    noteTypeName: 'Basic',
    css: '.card { color: black; }',
    front: 'Q',
    back,
  };
}

const parsedDeck: ParsedApkg = {
  collection: {
    noteTypes: new Map(),
    notes: new Map(),
    decks: new Map([[1, { id: 1, name: 'Test Deck' }]]),
    cards: [{ id: 1, nid: 1, did: 1, ord: 0 }],
  },
  mediaMap: new Map(),
  mediaEntries: new Map(),
  parsedAt: 0,
};

describe('ExportApkgToPdfUseCase print preview answer rule', () => {
  let previewService: Mocked<ApkgPreviewService>;
  let pdfRenderService: Mocked<PdfRenderService>;
  let useCase: ExportApkgToPdfUseCase;

  beforeEach(() => {
    previewService = {
      parse: vi.fn().mockResolvedValue(parsedDeck),
      getMeta: vi.fn().mockReturnValue({
        totalCards: 1,
        decks: [
          { id: 1, fullName: 'Test Deck', path: ['Test Deck'], cardCount: 1 },
        ],
      }),
      getCardsPage: vi.fn(),
      getMediaEntry: vi.fn(),
    } as unknown as Mocked<ApkgPreviewService>;

    pdfRenderService = {
      renderDocument: vi.fn(),
      renderPreviewImage: vi.fn().mockResolvedValue(Buffer.from('fake-png')),
    } as unknown as Mocked<PdfRenderService>;

    useCase = new ExportApkgToPdfUseCase(previewService, pdfRenderService);
  });

  async function previewBackCellFor(back: string): Promise<string> {
    previewService.getCardsPage.mockReturnValueOnce({
      cards: [cardWithBack(back)],
      nextCursor: null,
      total: 1,
    });
    await useCase.previewParsed(
      await useCase.parseForPreview(Buffer.from('fake-apkg')),
      undefined,
      3
    );
    const html: string =
      pdfRenderService.renderPreviewImage.mock.calls[0][0].html;
    return html.split(BACK_CELL_OPENING)[2];
  }

  it('previews only the answer after a FrontSide copy and its rule', async () => {
    const backCell = await previewBackCellFor('Q<hr id=answer>Answer');

    expect(backCell.slice(0, 'Answer</div>'.length)).toBe('Answer</div>');
  });

  it('previews a back of unclosed hr tags whole', async () => {
    const back = '<hr'.repeat(100_000);

    const backCell = await previewBackCellFor(back);

    expect(backCell.slice(0, back.length)).toBe(back);
  });
});
