import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const builtDecks = vi.hoisted(() => [] as { name: string }[]);

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
      builtDecks.push(
        ...JSON.parse(
          fs.readFileSync(
            path.join(this.currentDirectory, 'deck_info.json'),
            'utf8'
          )
        )
      );
      const apkgPath = path.join(this.currentDirectory, 'deck.apkg');
      fs.writeFileSync(apkgPath, 'apkg');
      return apkgPath;
    }
  },
}));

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
const PAGE =
  '<html><body><ul class="toggle"><li><details><summary>Which bone?</summary><p>Femur</p></details></li></ul></body></html>';

function uploaded(originalname: string, buffer: Buffer): UploadedFile {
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

describe('names of decks from one upload request', () => {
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
    builtDecks.length = 0;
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
    return {
      decks: builtDecks.map((deck) => deck.name).sort(),
      packages: result.ok ? result.packages.map((pkg) => pkg.name).sort() : [],
    };
  }

  it('names a lone Word upload after the document', async () => {
    expect(await convert([uploaded('Biology notes.docx', docx())])).toEqual({
      decks: ['Biology notes'],
      packages: ['Biology notes.apkg'],
    });
  });

  it('keeps the file ending when two files picked together share a name', async () => {
    expect(
      await convert([
        uploaded('notes.docx', docx()),
        uploaded('notes.html', Buffer.from(PAGE)),
      ])
    ).toEqual({
      decks: ['notes.docx', 'notes.html'],
      packages: ['notes.docx.apkg', 'notes.html.apkg'],
    });
  });
});
