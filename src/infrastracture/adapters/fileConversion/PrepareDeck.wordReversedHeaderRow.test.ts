import { vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { buildDocx, docxTable } from '../../../test/fakes/buildDocx';

const TABLE_ROWS: string[][] = [
  ['Osmosis', 'Water moving across a membrane'],
  ['Diffusion', 'Particles spreading from high to low concentration'],
  ['Active transport', 'Movement that uses ATP'],
];

function paragraph(text: string): string {
  return `<p>${text}</p>`;
}

describe('PrepareDeck: a Word table whose header row names the columns back to front', () => {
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
    setupTests();
  });

  afterEach(() => {
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function faces(contents: Buffer): Promise<string[][]> {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const result = await PrepareDeck({
      name: 'notes.docx',
      files: [{ name: 'notes.docx', contents }],
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      workspace,
      noLimits: true,
    });
    return (result?.deck.flatMap((deck) => deck.cards) ?? []).map((card) => [
      card.name,
      card.back,
    ]);
  }

  it('drops a Definition | Term row and keeps the first column on the front', async () => {
    const document = buildDocx({
      body: docxTable([['Definition', 'Term'], ...TABLE_ROWS]),
    });
    expect(await faces(document)).toEqual(
      TABLE_ROWS.map(([front, back]) => [paragraph(front), paragraph(back)])
    );
  });
});
