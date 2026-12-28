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

const docx = () =>
  Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
      ),
      '_rels/.rels': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
      ),
      'word/document.xml': strToU8(
        '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Mitosis - cell division</w:t></w:r></w:p><w:p><w:r><w:t>Osmosis - water moving across a membrane</w:t></w:r></w:p></w:body></w:document>'
      ),
    })
  );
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

const zipWithWordDeck = () =>
  uploaded(
    'a.zip',
    zipSync({
      'Biology.docx': docx(),
      'other.html': page('Other', 'Which other?'),
      'third.html': page('Third', 'Which third?'),
    })
  );

describe('decks of one upload that includes a zip', () => {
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
          .filter((entry) => entry.endsWith('.apkg'))
          .map((entry) => [
            entry,
            contents(path.join(workspace.location, entry)),
          ])
      ),
    };
  }

  it("keeps a Word deck when a later zip holds the user's own deck of that name", async () => {
    const { packages, files } = await convert([
      zipWithWordDeck(),
      uploaded(
        'b.zip',
        zipSync({
          'notes.html': page('Notes', 'Which note?'),
          'Biology.apkg': strToU8('made in Anki'),
        })
      ),
    ]);

    expect(packages['Biology.apkg'].cards).toEqual([
      'Mitosis - cell division',
      'Osmosis - water moving across a membrane',
    ]);
    expect(packages['Notes.apkg'].cards).toEqual(['Which note?']);
    expect(JSON.parse(files['Biology.apkg']).cards).toEqual([
      'Mitosis - cell division',
      'Osmosis - water moving across a membrane',
    ]);
    expect(files['Biology (2).apkg']).toBe('made in Anki');
  });

  it('keeps both decks when two zips each hold a Word file of the same name', async () => {
    const { files } = await convert([zipWithWordDeck(), zipWithWordDeck()]);

    expect(Object.keys(files).sort()).toEqual([
      'Biology (2).apkg',
      'Biology.apkg',
      'Other (2).apkg',
      'Other.apkg',
      'Third (2).apkg',
      'Third.apkg',
    ]);
  });

  it('still finds a picture from the zip for a page uploaded next to it', async () => {
    const { packages } = await convert([
      uploaded(
        'a.zip',
        zipSync({
          'bones.html': page('Bones', 'Which bone?'),
          'femur.png': strToU8('picture'),
        })
      ),
      uploaded(
        'page.html',
        page('Loose', 'Which picture?', '<img src="femur.png">')
      ),
    ]);

    expect(packages['Loose.apkg']).toEqual({
      cards: ['Which picture?'],
      media: 1,
    });
  });
});
