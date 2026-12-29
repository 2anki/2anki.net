import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';

vi.mock('../../data_layer', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../../services/events/eventsSinkInstance', async () =>
  (await import('../../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';

const ITEMS_CSV = [
  'Wie spät ist es?,What time is it?,"Entschuldigung, wie spät ist es?",<div style=""background-image: url(\'thumb_1.jpg\')""></div>,[sound:clip_1.mp3],Episode 1',
  'Ich habe Hunger,I am hungry,"Ich habe Hunger, du auch?",<div style=""background-image: url(\'thumb_2.jpg\')""></div>,[sound:clip_2.mp3],Episode 1',
].join('\n');

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const MP3_BYTES = new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, 0]);

function languageReactorExport(): Uint8Array {
  return zipSync({
    'items.csv': strToU8(ITEMS_CSV),
    'media/thumb_1.jpg': JPEG_BYTES,
    'media/thumb_2.jpg': JPEG_BYTES,
    'media/clip_1.mp3': MP3_BYTES,
    'media/clip_2.mp3': MP3_BYTES,
  });
}

interface ShippedCard {
  name: string;
  back: string;
  tags: string[];
  media: string[];
}

function shippedCards(root: string): ShippedCard[] {
  const deckInfo = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .find((entry) => entry.isFile() && entry.name === 'deck_info.json');
  if (deckInfo == null) throw new Error('no deck_info.json was written');
  const decks = JSON.parse(
    fs.readFileSync(path.join(deckInfo.parentPath, deckInfo.name), 'utf8')
  ) as Array<{ cards: ShippedCard[] }>;
  return decks.flatMap((deck) => deck.cards);
}

describe('getPackagesFromZip: a Language Reactor export zip', () => {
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

  async function convert(): Promise<ShippedCard[]> {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const result = await getPackagesFromZip(
      languageReactorExport(),
      false,
      new CardOption(CardOption.LoadDefaultOptions()),
      workspace
    );
    expect(result.packages.map((pkg) => pkg.cardCount)).toEqual([2]);
    return shippedCards(workspace.location);
  }

  it('makes one card per saved phrase from columns A and B', async () => {
    const cards = await convert();
    expect(cards.map((card) => [card.name, card.back])).toEqual([
      ['Wie spät ist es?', 'What time is it?'],
      ['Ich habe Hunger', 'I am hungry'],
    ]);
  });

  it('adds none of the images or audio in the zip to the deck', async () => {
    const cards = await convert();
    expect(cards.map((card) => card.media)).toEqual([[], []]);
    const shipped = JSON.stringify(cards);
    expect(shipped).not.toMatch(/thumb_\d\.jpg|clip_\d\.mp3|\[sound:/);
  });

  it('leaves the context sentence and source off the card', async () => {
    const shipped = JSON.stringify(await convert());
    expect(shipped).not.toMatch(/Entschuldigung|du auch|Episode 1/);
  });

  it('reads no tags from the export', async () => {
    const cards = await convert();
    expect(cards.map((card) => card.tags)).toEqual([[], []]);
  });
});
