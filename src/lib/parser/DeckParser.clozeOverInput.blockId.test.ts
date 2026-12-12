import { setupTests } from '../../test/configure-jest';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

const BLOCK_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const PAGE = `<html><head><title>Cells</title></head><body><article class="page sans"><header><h1 class="page-title">Cells</h1></header><div class="page-body"><ul id="${BLOCK_ID}" class="toggle"><li><details open=""><summary><code>Ribosomes</code> build <strong>proteins</strong></summary><p>From amino acids.</p></details></li></ul></div></article></body></html>`;

beforeEach(() => setupTests());

describe('a Notion-export toggle with a block id and both code and bold text', () => {
  it('ships a cloze card keyed on the front it had before', async () => {
    const workspace = new Workspace(true, 'fs');
    const parser = new DeckParser({
      name: 'cells.html',
      settings: new CardOption({ cherry: 'false', 'enable-input': 'true' }),
      files: [{ name: 'cells.html', contents: PAGE }],
      noLimits: true,
      workspace,
    });

    await parser.writeDeckInfo(workspace);
    const card = parser.payload[0].cards[0];

    expect(card.cloze).toBe(true);
    expect(card.name).not.toContain('{{type:');
    expect(card.enableInput).toBe(false);
    expect(card.notionId).toBe(BLOCK_ID);
    expect(card.guidFront).toContain('{{c1::Ribosomes}}');
    expect(card.guidFront).toContain('{{type:Input}}');
  });
});
