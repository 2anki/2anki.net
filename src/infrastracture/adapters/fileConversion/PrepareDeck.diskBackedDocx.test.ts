import { vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { File } from '../../../lib/zip/zip';
import { wordLayouts } from '../../../test/fakes/wordQuestionAnswerDocx';

function diskBackedFile(name: string, bytes: Buffer) {
  const reads = { count: 0 };
  const file: File = { name, size: bytes.length };
  Object.defineProperty(file, 'contents', {
    enumerable: true,
    get() {
      reads.count++;
      return Buffer.from(bytes);
    },
  });
  return { file, reads };
}

describe('PrepareDeck: a spilled .docx entry', () => {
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

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  const build = (file: File) => {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    return PrepareDeck({
      name: 'pairs.docx',
      files: [file],
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      noLimits: true,
      workspace,
    });
  };

  const cardsOf = (result: Awaited<ReturnType<typeof PrepareDeck>>) =>
    (result?.deck ?? []).map((deck) =>
      deck.cards.map((card) => [card.name, card.back])
    );

  it('reads the entry once and builds the same cards as the in-memory bytes', async () => {
    const bytes = wordLayouts.questionThenAnswerParagraphs();
    const spilled = diskBackedFile('pairs.docx', bytes);

    const fromDisk = await build(spilled.file);
    const inMemory = await build({ name: 'pairs.docx', contents: bytes });

    expect(spilled.reads.count).toBe(1);
    expect(cardsOf(fromDisk)).toEqual(cardsOf(inMemory));
    expect(fromDisk?.cardCount).toBeGreaterThan(0);
  });
});
