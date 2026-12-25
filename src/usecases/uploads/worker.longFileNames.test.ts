import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const builtDecks = vi.hoisted(() => [] as { name: string }[]);
const sofficeInputs = vi.hoisted(() => [] as string[]);
const PAGE_PNG = vi.hoisted(() =>
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
);

vi.mock('child_process', async (importActual) => {
  const actual = await importActual<typeof import('child_process')>();
  const { EventEmitter } = await import('node:events');
  const nodeFs = await import('node:fs');
  const nodePath = await import('node:path');
  const fakeSoffice = (args: readonly string[]) => {
    const input = args[args.length - 1];
    const outdir = args[args.indexOf('--outdir') + 1];
    sofficeInputs.push(input);
    const proc = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      exitCode: null,
      signalCode: null,
      pid: undefined,
    });
    setImmediate(() => {
      const stem = nodePath.basename(input, nodePath.extname(input));
      const exitCode = nodeFs.existsSync(input) ? 0 : 1;
      nodeFs.writeFileSync(
        nodePath.join(outdir, `${stem}.pdf`),
        '%PDF-1.4 slides'
      );
      proc.emit('close', exitCode, null);
    });
    return proc;
  };
  const spawn = ((command: string, args: readonly string[], options?: object) =>
    command.endsWith('soffice')
      ? fakeSoffice(args)
      : actual.spawn(command, args, options ?? {})) as typeof actual.spawn;
  return { ...actual, spawn, default: { ...actual, spawn } };
});

vi.mock('../../lib/pdf/getPageCount', () => ({
  getPageCount: vi.fn(async (pdfPath: string) => {
    const { readFileSync } = await import('node:fs');
    readFileSync(pdfPath);
    return 2;
  }),
}));

vi.mock('../../lib/pdf/convertPage', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/pdf/convertPage')>()),
  convertPage: vi.fn(async (pdfPath: string, pageNumber: number) => {
    const { writeFileSync } = await import('node:fs');
    const imagePath = `${pdfPath}-page${pageNumber}-${pageNumber}.png`;
    writeFileSync(
      imagePath,
      Buffer.concat([PAGE_PNG, Buffer.from(`page ${pageNumber}`)])
    );
    return imagePath;
  }),
}));

vi.mock('../../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    constructor(private readonly currentDirectory: string) {}
    async run(): Promise<string> {
      const deckInfo = JSON.parse(
        fs.readFileSync(
          path.join(this.currentDirectory, 'deck_info.json'),
          'utf8'
        )
      ) as { name: string }[];
      builtDecks.push(...deckInfo);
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

import { runUploadGenerationInWorker } from './worker';
import { pinConversionTaskInput } from '../../lib/conversionTaskInput';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import type { UploadedFile } from '../../lib/storage/types';
import getDeckFilename from '../../lib/anki/getDeckFilename';
import type {
  UploadGenerationResult,
  UploadGenerationTask,
} from './uploadGenerationTypes';

const LONG_JAPANESE_STEM = '細胞生物学の講義ノート第三回まとめ'
  .repeat(6)
  .slice(0, 100);
const SHORT_STEM = '講義';

function packageNames(result: UploadGenerationResult): string[] {
  return result.ok ? result.packages.map((pkg) => pkg.name) : [];
}

const NOTION_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
<ul class="toggle"><li><details><summary>What divides the nucleus?</summary><p>Mitosis</p></details></li></ul>
</body></html>`;

const FIXTURES = path.join(__dirname, '../../test/fixtures');

interface Upload {
  extension: string;
  contents: Buffer;
  mimetype: string;
  options: Record<string, string>;
}

const UPLOADS: Upload[] = [
  {
    extension: '.html',
    contents: Buffer.from(NOTION_HTML),
    mimetype: 'text/html',
    options: {},
  },
  {
    extension: '.pdf',
    contents: fs.readFileSync(path.join(FIXTURES, 'pdf-plain-text.pdf')),
    mimetype: 'application/pdf',
    options: { 'pdf-page-pairs': 'true' },
  },
  {
    extension: '.pptx',
    contents: fs.readFileSync(path.join(FIXTURES, 'powerpoint/slides.pptx')),
    mimetype:
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    options: {},
  },
];

function uploadedFile(name: string, upload: Upload): UploadedFile {
  return {
    fieldname: 'file',
    originalname: name,
    encoding: '7bit',
    mimetype: upload.mimetype,
    size: upload.contents.length,
    destination: '',
    filename: 'multer-generated-name',
    path: '',
    key: 'upload-key',
    buffer: upload.contents,
    stream: null as never,
  };
}

describe('an upload whose file name is over 255 bytes', () => {
  const workspaces: Workspace[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  const skipCreateDeck = process.env.SKIP_CREATE_DECK;

  beforeAll(() => {
    delete process.env.SKIP_CREATE_DECK;
  });

  afterAll(() => {
    if (skipCreateDeck != null) process.env.SKIP_CREATE_DECK = skipCreateDeck;
  });

  beforeEach(() => {
    builtDecks.length = 0;
    sofficeInputs.length = 0;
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

  async function convert(name: string, upload: Upload) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const task: UploadGenerationTask = {
      paying: false,
      files: [uploadedFile(name, upload)],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        ...upload.options,
      }),
      workspace,
      enqueuedAt: 0,
      userId: null,
    };
    const pinned = await pinConversionTaskInput(task);
    cleanups.push(pinned.cleanup);
    const result = await runUploadGenerationInWorker(pinned.task);
    return { result, pinnedPath: pinned.task.files[0].path };
  }

  describe.each(UPLOADS)('for a $extension file', (upload) => {
    const longName = `${LONG_JAPANESE_STEM}${upload.extension}`;

    it('is long enough to fail a 255-byte file name limit', () => {
      expect(Buffer.byteLength(longName, 'utf8')).toBeGreaterThan(255);
    });

    it('converts into a deck', async () => {
      const { result } = await convert(longName, upload);

      expect(result).toMatchObject({ ok: true });
      expect(builtDecks.length).toBeGreaterThan(0);
    });

    it('names the deck from the full original name, the way a short name is named', async () => {
      const short = await convert(`${SHORT_STEM}${upload.extension}`, upload);
      const shortDeckNames = builtDecks.splice(0).map((deck) => deck.name);
      const long = await convert(longName, upload);
      const longDeckNames = builtDecks.map((deck) => deck.name);

      expect(shortDeckNames.length).toBeGreaterThan(0);
      expect(longDeckNames).toEqual(
        shortDeckNames.map((name) =>
          name.replaceAll(SHORT_STEM, () => LONG_JAPANESE_STEM)
        )
      );
      expect(longDeckNames.join('\n')).toContain(LONG_JAPANESE_STEM);
      expect(packageNames(long.result)).toEqual(
        packageNames(short.result).map((name) =>
          getDeckFilename(name.replaceAll(SHORT_STEM, () => LONG_JAPANESE_STEM))
        )
      );
    });

    it('pins the upload under a name that keeps the extension and fits the cap', async () => {
      const { pinnedPath } = await convert(longName, upload);
      const pinnedName = path.basename(pinnedPath);

      expect(path.extname(pinnedName)).toBe(upload.extension);
      expect(Buffer.byteLength(pinnedName, 'utf8')).toBeLessThanOrEqual(200);
    });
  });

  it('hands LibreOffice a .pptx file name that fits the cap', async () => {
    const pptx = UPLOADS[2];
    await convert(`${LONG_JAPANESE_STEM}.pptx`, pptx);
    const input = path.basename(sofficeInputs[0]);

    expect(path.extname(input)).toBe('.pptx');
    expect(Buffer.byteLength(input, 'utf8')).toBeLessThanOrEqual(200);
  });
});
