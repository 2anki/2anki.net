import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { wordLayouts } from '../../../test/fakes/wordQuestionAnswerDocx';

const FIXTURES = path.join(__dirname, '../../../test/fixtures');

function fixture(name: string): Buffer {
  return fs.readFileSync(path.join(FIXTURES, name));
}

const FAMILIES: readonly (readonly [string, string, () => Buffer])[] = [
  [
    'a Notion HTML export',
    'Nested Toggles.html',
    () => fixture('Nested Toggles.html'),
  ],
  [
    'a Notion export with cloze',
    'Some Cloze Deletions 1a118169ada841a99a9aaccc7eaa6775.html',
    () => fixture('Some Cloze Deletions 1a118169ada841a99a9aaccc7eaa6775.html'),
  ],
  ['Markdown', 'simple-deck.md', () => fixture('simple-deck.md')],
  [
    'Markdown with nested bullets',
    'notion-nested-bullets.md',
    () => fixture('notion-nested-bullets.md'),
  ],
  [
    'plain text',
    'notes.txt',
    () =>
      Buffer.from(
        'Frontal bone - forms the forehead\nBiceps - flexes the elbow\nPhrenic nerve - supplies the diaphragm\n'
      ),
  ],
  [
    'CSV',
    'notes.csv',
    () =>
      Buffer.from(
        'front,back\nFrontal bone,Forms the forehead\nBiceps,Flexes the elbow\nLonely line,\n'
      ),
  ],
  [
    'plain HTML lines',
    'notes.html',
    () =>
      Buffer.from(
        '<html><body><p>Frontal bone forms the forehead</p><p>Biceps flexes the elbow</p></body></html>'
      ),
  ],
  [
    'a Word file the automatic pass pairs',
    'pairs.docx',
    () => wordLayouts.questionThenAnswerParagraphs(),
  ],
  [
    'a Word file with lettered options',
    'options.docx',
    () => wordLayouts.letteredOptions(),
  ],
];

describe('PrepareDeck: inputs that never ask how a Word file is written', () => {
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
  });

  it.each(FAMILIES)(
    'builds %s exactly as the snapshot recorded on main',
    async (_label, name, contents) => {
      const workspace = new Workspace(true, 'fs');
      workspaces.push(workspace);
      const result = await PrepareDeck({
        name,
        files: [{ name, contents: contents() }],
        settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
        noLimits: true,
        workspace,
      });
      expect({
        name: result?.name,
        cardCount: result?.cardCount,
        mcqCount: result?.mcqCount,
        emptyBackCount: result?.emptyBackCount,
        blankBackCount: result?.blankBackCount,
        cardsHeldBack: result?.cardsHeldBack,
        warning: result?.warning,
        decks: (result?.deck ?? []).map((deck) => ({
          name: deck.name,
          cards: deck.cards.map((card) => [card.name, card.back, card.cloze]),
        })),
      }).toMatchSnapshot();
    }
  );
});
