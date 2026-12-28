import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../lib/anki/CardGenerator', () => {
  const build = (deckInfoPath: string, output?: string) => {
    const directory = path.dirname(deckInfoPath);
    const decks: {
      name: string;
      cards: { name: string; media?: string[] }[];
    }[] = JSON.parse(fs.readFileSync(deckInfoPath, 'utf8'));
    const apkgPath =
      output ?? path.join(directory, `${decks[0].name}-built.apkg`);
    const cards = decks.flatMap((deck) => deck.cards);
    fs.writeFileSync(
      apkgPath,
      JSON.stringify({
        cards: cards.map((card) => card.name.replace(/<[^>]*>/g, '').trim()),
        media: cards.flatMap((card) => card.media ?? []).length,
      })
    );
    return apkgPath;
  };
  return {
    __esModule: true,
    default: class FakePythonCardGenerator {
      constructor(private readonly currentDirectory: string) {}
      async run(): Promise<string> {
        return build(path.join(this.currentDirectory, 'deck_info.json'));
      }
      async runBatch(
        entries: { input: string; output: string }[]
      ): Promise<string[]> {
        return entries.map((entry) => build(entry.input, entry.output));
      }
    },
  };
});

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import { strToU8, zipSync } from 'fflate';
import { runUploadGenerationInWorker } from './worker';
import { pinConversionTaskInput } from '../../lib/conversionTaskInput';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import type { UploadedFile } from '../../lib/storage/types';

const page = (title: string, question: string, answer = 'Yes') =>
  strToU8(
    `<html><head><title>${title}</title></head><body><ul class="toggle"><li><details><summary>${question}</summary><p>${answer}</p></details></li></ul></body></html>`
  );

function uploaded(originalname: string, contents: Uint8Array): UploadedFile {
  const buffer = Buffer.from(contents);
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype: 'application/octet-stream',
    size: buffer.length,
    destination: '',
    filename: `stored-${originalname}`,
    path: '',
    key: `key-${originalname}`,
    buffer,
    stream: null as never,
  };
}

describe('files named like decks in an upload that includes a zip', () => {
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;
  const workspaces: Workspace[] = [];
  const cleanups: (() => Promise<void>)[] = [];

  beforeAll(() => {
    delete process.env.SKIP_CREATE_DECK;
  });

  afterAll(() => {
    if (skipCreateDeck != null) process.env.SKIP_CREATE_DECK = skipCreateDeck;
  });

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) await cleanup();
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  async function convert(files: UploadedFile[]) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const pinned = await pinConversionTaskInput({
      paying: false,
      files,
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      workspace,
      enqueuedAt: 0,
      userId: null,
    });
    cleanups.push(pinned.cleanup);
    const result = await runUploadGenerationInWorker(pinned.task);
    if (!result.ok) throw new Error(result.error.message);
    const contents = (apkgPath: string) => fs.readFileSync(apkgPath, 'utf8');
    return {
      packages: Object.fromEntries(
        result.packages.map((pkg) => [
          pkg.name,
          JSON.parse(contents(pkg.apkgPath!)),
        ])
      ),
      files: Object.fromEntries(
        fs
          .readdirSync(workspace.location)
          .filter(
            (entry) =>
              entry.endsWith('.apkg') &&
              fs.lstatSync(path.join(workspace.location, entry)).isFile()
          )
          .map((entry) => [
            entry,
            contents(path.join(workspace.location, entry)),
          ])
      ),
    };
  }

  it("keeps both of the user's own decks when their name is as long as a name can be", async () => {
    const longName = `${'x'.repeat(250)}.apkg`;
    const { packages, files } = await convert([
      uploaded(
        'a.zip',
        zipSync({
          'a.html': page('First', 'Which first?'),
          [longName]: strToU8('first own deck'),
        })
      ),
      uploaded(
        'b.zip',
        zipSync({
          'b.html': page('Second', 'Which second?'),
          [longName]: strToU8('second own deck'),
        })
      ),
    ]);

    expect(packages['First.apkg'].cards).toEqual(['Which first?']);
    expect(packages['Second.apkg'].cards).toEqual(['Which second?']);
    expect(files[longName]).toBe('first own deck');
    expect(files[`${'x'.repeat(246)} (2).apkg`]).toBe('second own deck');
  });

  it('still finds a picture in a zip folder whose name ends like a deck', async () => {
    const { packages } = await convert([
      uploaded(
        'a.zip',
        zipSync({
          'a.html': page('First', 'Which first?'),
          'Old.apkg/femur.png': strToU8('picture'),
        })
      ),
      uploaded(
        'page.html',
        page('Loose', 'Which picture?', '<img src="Old.apkg/femur.png">')
      ),
    ]);

    expect(packages['Loose.apkg']).toEqual({
      cards: ['Which picture?'],
      media: 1,
    });
  });
});
