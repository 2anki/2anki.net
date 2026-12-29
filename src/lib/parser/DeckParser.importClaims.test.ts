import { vi } from 'vitest';

import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

// The real exporter shells out to the Python venv; these tests only need the
// payload tryExperimental hands it.
vi.mock('./exporters/CustomExporter', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      configure: vi.fn(),
      save: vi.fn().mockResolvedValue(Buffer.from('fake-apkg')),
    };
  }),
}));

beforeEach(() => setupTests());

async function fallbackCards(name: string, contents: string) {
  const parser = new DeckParser({
    name,
    settings: new CardOption({ cloze: 'false' }),
    files: [{ name, contents: Buffer.from(contents) }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
  await parser.tryExperimental();
  return parser.payload.flatMap((deck) => deck.cards);
}

describe('what an import landing page promises', () => {
  it('does not read a tag column in a CSV', async () => {
    const cards = await fallbackCards(
      'tagged.csv',
      'front,back,tags\nQ,A,geography'
    );

    expect(cards.map((card) => [card.name, card.back, card.tags])).toEqual([
      ['Q', 'A', []],
    ]);
  });

  it('leaves Pleco category lines off every card', async () => {
    const cards = await fallbackCards(
      'userdict.txt',
      '谢谢\txièxie\tthank you\n//Food\n你好\tnǐhǎo\thello'
    );

    expect(cards.map((card) => [card.name, card.back])).toEqual([
      ['谢谢', 'xièxie\tthank you'],
      ['你好', 'nǐhǎo\thello'],
    ]);
  });
});
