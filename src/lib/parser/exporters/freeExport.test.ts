import fs from 'node:fs';

import { DeckParser } from '../DeckParser';
import CardOption from '../Settings';
import Workspace from '../WorkSpace';

async function exportedDecks(noLimits: boolean) {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'notes.html',
    settings: new CardOption({}),
    files: [
      {
        name: 'notes.html',
        contents:
          '<ul class="toggle"><li><details><summary>Question</summary><p>Answer</p></details></li></ul>',
      },
    ],
    noLimits,
    workspace,
  });
  await parser.build(workspace);
  return JSON.parse(
    fs.readFileSync(parser.customExporter.deckInfoPath(), 'utf8')
  ) as Array<{ freeExport?: boolean }>;
}

describe('free export flag on an uploaded deck', () => {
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

  it('marks every deck of a free upload', async () => {
    const decks = await exportedDecks(false);

    expect(decks.map((deck) => deck.freeExport)).toEqual([true]);
  });

  it('leaves a paying upload unmarked', async () => {
    const decks = await exportedDecks(true);

    expect(decks.map((deck) => deck.freeExport)).toEqual([false]);
  });
});
