import { vi } from 'vitest';
import fs from 'node:fs';

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import CardOption from '../parser/Settings/CardOption';
import Workspace from '../parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';
import type { UploadedFile } from '../storage/types';
import { asReadableUpload, rtfEntryAsText } from './readableUpload';

const HEADLESS_BULLETS_RTF = Buffer.from(
  String.raw`{\rtf1\ansi\deff0 {\fonttbl {\f0 Helvetica;}}` +
    String.raw`\f0 - Magma - molten rock below the surface\par ` +
    String.raw`- Lava - molten rock above the surface\par }`,
  'latin1'
);

describe('an RTF of bullet lines with no heading', () => {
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
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  async function decksOf(name: string, contents: Buffer) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const result = await PrepareDeck({
      name,
      files: [{ name, contents }],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: true,
      workspace,
    });
    return (result?.deck ?? []).map((deck) => ({
      name: deck.name,
      guidDeckName: deck.guidDeckName,
      cards: deck.cards.length,
    }));
  }

  it('uploaded alone, names the deck after the file', async () => {
    const readable = asReadableUpload(
      {
        originalname: 'Volcano facts.rtf',
        size: 10,
        key: 'k',
      } as unknown as UploadedFile,
      HEADLESS_BULLETS_RTF
    );

    const decks = await decksOf(readable.file.originalname, readable.contents);

    expect(decks).toEqual([
      { name: 'Volcano facts', guidDeckName: 'Default', cards: 2 },
    ]);
  });

  it('as a zip entry, names the deck after the file', async () => {
    const entry = rtfEntryAsText('Volcano facts.rtf', HEADLESS_BULLETS_RTF);

    const decks = await decksOf(entry.name, Buffer.from(entry.contents));

    expect(decks).toEqual([
      { name: 'Volcano facts', guidDeckName: 'Default', cards: 2 },
    ]);
  });
});
