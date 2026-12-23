import { vi } from 'vitest';
import fs from 'node:fs';
import { strToU8, zipSync } from 'fflate';

const builtDeckInfos = vi.hoisted(() => [] as string[]);

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../../lib/anki/CardGenerator', async () => {
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');
  return {
    __esModule: true,
    default: class FakePythonCardGenerator {
      constructor(private readonly currentDirectory: string) {}

      async run(): Promise<string> {
        const deckInfoPath = nodePath.join(
          this.currentDirectory,
          'deck_info.json'
        );
        builtDeckInfos.push(nodeFs.readFileSync(deckInfoPath, 'utf8'));
        const apkgPath = nodePath.join(this.currentDirectory, 'deck.apkg');
        nodeFs.writeFileSync(apkgPath, 'apkg');
        return nodeFs.realpathSync(apkgPath);
      }

      async runBatch(
        entries: { input: string; output: string }[]
      ): Promise<string[]> {
        return entries.map((entry) => {
          builtDeckInfos.push(nodeFs.readFileSync(entry.input, 'utf8'));
          nodeFs.writeFileSync(entry.output, 'apkg');
          return entry.output;
        });
      }
    },
  };
});

import { PrepareDeck } from './PrepareDeck';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import { getPackagesFromZip } from '../../../usecases/uploads/getPackagesFromZip';
import { MULTI_TOGGLE_LIST_PAGES } from '../../../lib/parser/__fixtures__/togglesInOneListPages';

const PAGE_NAME = 'Toggles.html';

const EXPECTED_CARDS = [
  {
    name: "<div class='toggle'>Question one</div>",
    back: '<p>Answer one</p>',
  },
  {
    name: "<div class='toggle'>Question two</div>",
    back: '<p>Answer two</p>',
  },
  {
    name: "<div class='toggle'>Question three</div>",
    back: '<p>Answer three</p>',
  },
];

interface BuiltCard {
  name: string;
  back: string;
}

function cardsOfDeckInfo(deckInfoJson: string): BuiltCard[] {
  const decks: { cards: BuiltCard[] }[] = JSON.parse(deckInfoJson);
  return decks.flatMap((deck) =>
    deck.cards.map(({ name, back }) => ({ name, back }))
  );
}

describe('PrepareDeck: several toggles in one ul.toggle', () => {
  const workspaces: Workspace[] = [];
  beforeEach(() => {
    setupTests();
    // CI sets SKIP_CREATE_DECK, which bypasses the card generator these tests read from.
    vi.stubEnv('SKIP_CREATE_DECK', '');
    builtDeckInfos.length = 0;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const used of workspaces.splice(0)) {
      fs.rmSync(used.location, { recursive: true, force: true });
    }
  });

  const settings = () => new CardOption({ ...CardOption.LoadDefaultOptions() });

  it.each(Object.keys(MULTI_TOGGLE_LIST_PAGES))(
    'an uploaded HTML file with %s gives one card per toggle',
    async (pageLabel) => {
      const workspace = new Workspace(true, 'fs');
      workspaces.push(workspace);

      const result = await PrepareDeck({
        name: PAGE_NAME,
        files: [
          { name: PAGE_NAME, contents: MULTI_TOGGLE_LIST_PAGES[pageLabel] },
        ],
        settings: settings(),
        noLimits: true,
        workspace,
      });

      expect(result?.cardCount).toBe(3);
      expect(
        (result?.deck ?? []).flatMap((deck) =>
          deck.cards.map(({ name, back }) => ({ name, back }))
        )
      ).toEqual(EXPECTED_CARDS);
    }
  );

  it.each(Object.keys(MULTI_TOGGLE_LIST_PAGES))(
    'a zip upload holding an HTML file with %s gives one card per toggle',
    async (pageLabel) => {
      const workspace = new Workspace(true, 'fs');
      workspaces.push(workspace);
      const zip = Buffer.from(
        zipSync({
          [PAGE_NAME]: strToU8(MULTI_TOGGLE_LIST_PAGES[pageLabel]),
        })
      );

      const { packages } = await getPackagesFromZip(
        zip,
        true,
        settings(),
        workspace
      );

      expect(packages.map((pkg) => pkg.cardCount)).toEqual([3]);
      expect(builtDeckInfos.flatMap(cardsOfDeckInfo)).toEqual(EXPECTED_CARDS);
    }
  );
});
