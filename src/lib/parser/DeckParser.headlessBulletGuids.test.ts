import { setupTests } from '../../test/configure-jest';
import { parseApkgNotes } from '../../services/ApkgPreviewService/parseApkgNotes';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const BULLETS =
  '- Magma - molten rock below the surface\n- Lava - molten rock above the surface\n';

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

async function buildFallbackDeck(contents: string) {
  const workspace = new Workspace(true, 'fs');
  const parser = new DeckParser({
    name: 'Volcano facts.txt',
    settings: new CardOption({}),
    files: [{ name: 'Volcano facts.txt', contents: Buffer.from(contents) }],
    noLimits: true,
    workspace,
  });
  const { notes } = await parseApkgNotes(await parser.tryExperimental());
  return {
    deckName: parser.payload[0].name,
    guids: notes.map((note) => note.guid),
  };
}

describeWithPython('card identity of a headless bullet .txt', () => {
  it('ships the guids the deck had while it was named Default', async () => {
    const namedDefault = await buildFallbackDeck(`# Default\n${BULLETS}`);
    const headless = await buildFallbackDeck(BULLETS);

    expect([namedDefault.deckName, headless.deckName]).toEqual([
      'Default',
      'Volcano facts',
    ]);
    expect(headless.guids).toHaveLength(2);
    expect(headless.guids).toEqual(namedDefault.guids);
  });
});
