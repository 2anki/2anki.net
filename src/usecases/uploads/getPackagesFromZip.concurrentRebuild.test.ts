import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';

interface WrittenDeck {
  name: string;
  id: number;
  cards: { name: string; back: string; media: string[] }[];
}

const python = vi.hoisted(() => ({
  refusedInputs: [] as string[],
  started: 0,
  releaseRuns: () => undefined as void,
  bothRunsStarted: Promise.resolve(),
}));

function pictureWithEachCard(deckInfoPath: string): WrittenDeck[] {
  const decks = JSON.parse(
    fs.readFileSync(deckInfoPath, 'utf8')
  ) as WrittenDeck[];
  return decks.map((deck) => ({
    ...deck,
    cards: deck.cards.map((card) => ({
      ...card,
      media: card.media.map((media) =>
        fs.readFileSync(path.join(path.dirname(deckInfoPath), media), 'utf8')
      ),
    })),
  }));
}

vi.mock('../../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}

    async run(): Promise<string> {
      python.started += 1;
      if (python.started === 2) python.releaseRuns();
      await python.bothRunsStarted;
      const decks = pictureWithEachCard(
        path.join(this.currentDirectory, 'deck_info.json')
      );
      const [deck] = decks;
      const apkgPath = path.join(
        this.currentDirectory,
        `${deck.name}-${deck.id}.apkg`
      );
      fs.writeFileSync(apkgPath, JSON.stringify(decks));
      return apkgPath;
    }

    async runBatch(
      entries: { input: string; output: string }[]
    ): Promise<string[]> {
      return entries.flatMap((entry) => {
        const payload = JSON.stringify(pictureWithEachCard(entry.input));
        if (python.refusedInputs.some((refused) => payload.includes(refused))) {
          return [];
        }
        fs.writeFileSync(entry.output, payload);
        return [entry.output];
      });
    }
  },
}));

import { getPackagesFromZip } from './getPackagesFromZip';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';

const page = (title: string) =>
  strToU8(
    `<html><head><title>${title}</title></head><body><ul class="toggle"><li><details><summary>Question ${title}?</summary><p>Answer ${title}</p><img src="${title}.png"></details></li></ul></body></html>`
  );
const picture = (title: string) => strToU8(`picture of ${title}`);

describe('two batches of one zip rebuilding decks at the same time', () => {
  const environment = { ...process.env };
  let workspace: Workspace;

  beforeEach(() => {
    setupTests();
    delete process.env.SKIP_CREATE_DECK;
    process.env.MAX_PYTHON_WORKERS = '2';
    process.env.CONVERSION_WORKERS = '1';
    python.started = 0;
    python.bothRunsStarted = new Promise<void>((resolve) => {
      python.releaseRuns = resolve;
    });
    workspace = new Workspace(true, 'fs');
  });

  afterEach(() => {
    process.env = { ...environment };
    fs.rmSync(workspace.location, { recursive: true, force: true });
  });

  it('delivers every deck with its own cards and image at its own path', async () => {
    python.refusedInputs = ['Question Alpha?', 'Question Gamma?'];
    const titles = ['Alpha', 'Beta', 'Gamma', 'Delta'];
    const files = Object.fromEntries([
      ...titles.map((title) => [`${title}.html`, page(title)]),
      ...titles.map((title) => [`${title}.png`, picture(title)]),
    ]);

    const { packages, warnings } = await getPackagesFromZip(
      Buffer.from(zipSync(files)),
      true,
      new CardOption(CardOption.LoadDefaultOptions()),
      workspace
    );

    expect(python.started).toBe(2);
    const built = packages.map((pkg) => {
      const apkgPath = pkg.apkgPath as string;
      const [deck] = JSON.parse(
        fs.readFileSync(apkgPath, 'utf8')
      ) as WrittenDeck[];
      return {
        packageName: pkg.name,
        cardCount: pkg.cardCount,
        folder: path.dirname(apkgPath),
        file: path.basename(apkgPath).replace(/-\d+\.apkg$/, '.apkg'),
        questions: deck.cards.map((each) => each.name),
        images: deck.cards.flatMap((each) => each.media),
      };
    });
    const byName = (a: { packageName: string }, b: { packageName: string }) =>
      a.packageName.localeCompare(b.packageName);
    expect(built.sort(byName)).toEqual(
      ['Alpha', 'Beta', 'Delta', 'Gamma'].map((title) => ({
        packageName: `${title}.apkg`,
        cardCount: 1,
        folder: path.resolve(workspace.location),
        file: `${title}.apkg`,
        questions: [expect.stringContaining(`Question ${title}?`)],
        images: [`picture of ${title}`],
      }))
    );
    expect(
      fs
        .readdirSync(workspace.location)
        .filter((name) => name.endsWith('.apkg'))
        .sort()
    ).toEqual(packages.map((pkg) => path.basename(pkg.apkgPath ?? '')).sort());
    expect(warnings).toEqual([]);
  });
});
