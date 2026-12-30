import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { setupTests } from '../../test/configure-jest';
import { parseApkgNotes } from '../../services/ApkgPreviewService/parseApkgNotes';
import CardOption from '../parser/Settings/CardOption';
import { DeckParser } from '../parser/DeckParser';
import Workspace from '../parser/WorkSpace';
import { mergeDecks } from './mergeDecks';

beforeEach(() => setupTests());

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

async function buildDeck(name: string, contents: string): Promise<Buffer> {
  const parser = new DeckParser({
    name,
    settings: new CardOption({}),
    files: [{ name, contents: Buffer.from(contents) }],
    noLimits: true,
    workspace: new Workspace(true, 'fs'),
  });
  return parser.tryExperimental();
}

describeWithPython('mergeDecks with the real script', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-decks-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('puts a built deck under the parent and refuses a file that is not a deck', async () => {
    const deck = path.join(dir, '0.apkg');
    fs.writeFileSync(
      deck,
      await buildDeck(
        'Volcanoes.txt',
        '# Volcanoes\n- Magma - molten rock below the surface\n'
      )
    );
    const broken = path.join(dir, '1.apkg');
    fs.writeFileSync(broken, 'not a zip');
    const out = path.join(dir, 'out.apkg');

    const results = await mergeDecks(out, '2anki', [
      { path: deck, name: 'Volcanoes' },
      { path: broken, name: 'Broken' },
    ]);

    expect(results).toEqual([
      { index: 0, status: 'merged', notes: 1, duplicates: 0 },
      { index: 1, status: 'refused', reason: 'File is not a zip file' },
    ]);
    const { deckName, notes } = await parseApkgNotes(fs.readFileSync(out));
    expect(deckName).toBe('2anki::Volcanoes');
    expect(notes).toHaveLength(1);
  });
});
