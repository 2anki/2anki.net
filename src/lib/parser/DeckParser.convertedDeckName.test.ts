import { setupTests } from '../../test/configure-jest';
import { parseApkgNotes } from '../../services/ApkgPreviewService/parseApkgNotes';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

beforeEach(() => setupTests());

const PAGE =
  '<html><body><ul class="toggle"><li><details><summary>Which bone?</summary><p>Femur</p></details></li><li><details><summary>Which muscle?</summary><p>Biceps</p></details></li></ul></body></html>';

function parserFor(uploadedNames: string[], workspace: Workspace) {
  return new DeckParser({
    name: 'notes.docx.html',
    settings: new CardOption({ cherry: 'false' }),
    files: [
      ...uploadedNames.map((name) => ({ name, contents: 'source bytes' })),
      { name: 'notes.docx.html', contents: PAGE },
    ],
    noLimits: true,
    workspace,
  });
}

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

describeWithPython('card identity of a deck renamed from its file name', () => {
  it('ships the guids the deck had while it was named after the converted file', async () => {
    const build = async (uploadedNames: string[]) => {
      const workspace = new Workspace(true, 'fs');
      const parser = parserFor(uploadedNames, workspace);
      const { notes } = await parseApkgNotes(await parser.build(workspace));
      return {
        deckName: parser.payload[0].name,
        guids: notes.map((note) => note.guid),
      };
    };

    const before = await build([]);
    const after = await build(['notes.docx']);

    expect([before.deckName, after.deckName]).toEqual([
      'notes.docx.html',
      'notes',
    ]);
    expect(after.guids).toHaveLength(2);
    expect(after.guids).toEqual(before.guids);
  });
});
