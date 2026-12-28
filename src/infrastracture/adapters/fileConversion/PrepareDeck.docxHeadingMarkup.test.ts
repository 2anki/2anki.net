import { vi, type Mock } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../lib/claude/ClaudeService', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/ClaudeService')
  >('../../../lib/claude/ClaudeService');
  return { ...actual, generateDeckInfo: vi.fn() };
});

vi.mock('../../../lib/claude/aiSpendGuard', async () => {
  const actual = await vi.importActual<
    typeof import('../../../lib/claude/aiSpendGuard')
  >('../../../lib/claude/aiSpendGuard');
  return {
    ...actual,
    getAiBudgetStatus: vi
      .fn()
      .mockResolvedValue({ exhausted: false, balance: null }),
  };
});

import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { generateDeckInfo as generateDeckInfoImport } from '../../../lib/claude/ClaudeService';
import {
  DOCX_MIME,
  extractAttachmentText,
} from '../../../usecases/chat/extractAttachmentText';
import {
  buildDocx,
  docxParagraph,
  docxRun,
} from '../../../test/fakes/buildDocx';
import { conversionChildInProcess } from '../../../test/fakes/conversionChildInProcess';
import { setupTests } from '../../../test/configure-jest';
import { censusUploadedFile } from './documentStructureCensus';
import { PrepareDeck } from './PrepareDeck';

const generateDeckInfo = generateDeckInfoImport as unknown as Mock;

function headedDocx(headingText: string): Buffer {
  return buildDocx({
    body:
      docxParagraph(docxRun(headingText), { style: 'Heading1' }) +
      docxParagraph(docxRun('Holds other elements'), { listId: '1' }),
  });
}

describe('a Word heading with markup typed in it', () => {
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

  beforeEach(() => setupTests());

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  async function fronts(
    contents: Buffer,
    options: Record<string, string> = {}
  ) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const result = await PrepareDeck({
      name: 'notes.docx',
      files: [{ name: 'notes.docx', contents }],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        ...options,
      }),
      noLimits: true,
      workspace,
    });
    return result?.deck.flatMap((deck) => deck.cards.map((card) => card.name));
  }

  it('keeps a typed entity as the text that was typed', async () => {
    expect(await fronts(headedDocx('Type &lt; for less'))).toEqual([
      "<div class='toggle'>Type &amp;lt; for less</div>",
    ]);
  });

  it('keeps a typed tag as text with overlapping cloze on', async () => {
    const names = await fronts(headedDocx('What does <div> do?'), {
      'overlapping-cloze': 'show-all',
    });

    expect(names?.join('')).toContain('What does &lt;div&gt; do?');
  });

  it('hands Claude a typed tag as text', async () => {
    generateDeckInfo.mockResolvedValueOnce([]);

    await fronts(headedDocx('What does <div> do?'), {
      'claude-ai-flashcards': 'true',
    });

    expect(generateDeckInfo.mock.calls[0][0]).toContain(
      '<summary>What does &lt;div&gt; do?'
    );
  });

  it('keeps a typed tag in the text read from a chat attachment', async () => {
    conversionChildInProcess();

    const [attachment] = await extractAttachmentText(
      [
        {
          mimeType: DOCX_MIME,
          data: headedDocx('What does <div> do?'),
          fileName: 'notes.docx',
        },
      ],
      4242
    );

    expect(attachment.text).toContain('What does <div> do?');
  });

  it('does not count a typed list tag as structure in the census', async () => {
    conversionChildInProcess();
    const census = (heading: string) =>
      censusUploadedFile({
        originalname: 'notes.docx',
        buffer: headedDocx(heading),
      });

    const typed = await census('What does <ul><li> do?');
    const plain = await census('What does a list do?');

    const structure = plain as { listItems: number; toggles: number };
    expect(typed).toMatchObject({
      listItems: structure.listItems,
      toggles: structure.toggles,
    });
  });
});
