import { vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

vi.mock('../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from '../../infrastracture/adapters/fileConversion/PrepareDeck';
import CardOption from '../parser/Settings/CardOption';
import Workspace from '../parser/WorkSpace';
import { setupTests } from '../../test/configure-jest';
import { nameFromContent } from '../storage/sniffUpload';
import type { UploadedFile } from '../storage/types';
import { asReadableUpload } from './readableUpload';

const FIXTURES = path.join(__dirname, '../../test/fixtures');

function utf16le(text: string): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(text, 'utf16le'),
  ]);
}

function utf16be(text: string): Buffer {
  return Buffer.concat([
    Buffer.from([0xfe, 0xff]),
    Buffer.from(text, 'utf16le').swap16(),
  ]);
}

const TWINS: readonly (readonly [string, string])[] = [
  [
    'notes.txt',
    'Frontal bone - forms the forehead\nСердце - качает кровь\n心臓 - 血液を送り出す\n',
  ],
  [
    'notes.csv',
    'front,back\nMitosis,Zellteilung\n細胞分裂,cell division 🧬\nLonely line,\n',
  ],
  [
    'notes.tsv',
    'front\tback\r\nBiceps\tBeugt den Ellbogen\r\nκύτταρο\tcell\r\n',
  ],
  [
    'notes.md',
    '# Biology\n\n- Mitosis\n  - Zellteilung\n- 減数分裂\n  - meiosis\n',
  ],
  [
    'notes.html',
    '<html><body><p>Frontal bone forms the forehead</p><p>Ελληνικά καρδιά</p></body></html>',
  ],
];

function textFixtures(): (readonly [string, string, Buffer])[] {
  return fs
    .readdirSync(FIXTURES)
    .filter((name) => /\.(txt|csv|tsv|md|html)$/i.test(name))
    .filter((name) => !name.includes('remote'))
    .map(
      (name) =>
        [
          `the ${name} fixture`,
          name,
          fs.readFileSync(path.join(FIXTURES, name)),
        ] as const
    );
}

const AS_MAIN: (readonly [string, string, Buffer])[] = [
  ...textFixtures(),
  [
    'a .csv with an odd length after FF FE',
    'cut.csv',
    Buffer.concat([utf16le('a,b\nc,d\n'), Buffer.from([0x65])]),
  ],
  [
    'a .txt with a lone surrogate',
    'cut.txt',
    utf16be('Mitosis - cell division\n\uD83D\n'),
  ],
  [
    'a .csv with a U+0000 code unit',
    'nul.csv',
    utf16le('front,back\nMitosis,cell\u0000division\n'),
  ],
  [
    'a .csv behind FF FE with ASCII rows',
    'latin.csv',
    Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('front,back\nMitosis,cell division\n'),
    ]),
  ],
  [
    'a .csv behind a UTF-8 mark',
    'bom.csv',
    Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('front,back\nMitosis,Zellteilung\n'),
    ]),
  ],
  [
    'an extensionless UTF-16 file',
    'notes',
    utf16le('Mitosis - cell division\nMeiosis - gametes\n'),
  ],
];

function upload(originalname: string): UploadedFile {
  return { originalname, size: 10, key: 'k' } as unknown as UploadedFile;
}

describe('asReadableUpload: the deck each upload builds', () => {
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

  async function deckOf(name: string, contents: Buffer) {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const result = await PrepareDeck({
      name,
      files: [{ name, contents }],
      settings: new CardOption({ ...CardOption.LoadDefaultOptions() }),
      noLimits: true,
      workspace,
    }).catch((error: unknown) =>
      error instanceof Error ? { error: [error.name, error.message] } : null
    );
    if (result != null && 'error' in result) return result;
    return {
      name: result?.name,
      cardCount: result?.cardCount,
      warning: result?.warning,
      decks: (result?.deck ?? []).map(({ id: _id, ...deck }) => deck),
    };
  }

  it.each(
    TWINS.flatMap(([name, text]) => [
      [name, 'little-endian', text, utf16le(text)] as const,
      [name, 'big-endian', text, utf16be(text)] as const,
    ])
  )(
    'builds a %s saved as %s UTF-16 into the deck of its UTF-8 twin',
    async (name, _order, text, bytes) => {
      const readable = asReadableUpload(upload(name), bytes);

      const fromUtf16 = await deckOf(
        readable.file.originalname,
        readable.contents
      );
      const fromUtf8 = await deckOf(name, Buffer.from(text, 'utf8'));

      expect(fromUtf8).toMatchObject({ cardCount: expect.any(Number) });
      expect(fromUtf8).not.toMatchObject({ cardCount: 0 });
      expect(fromUtf16).toEqual(fromUtf8);
    }
  );

  it.each(AS_MAIN)(
    'builds %s into the deck main builds: same note types, fields and GUID inputs',
    async (_label, name, bytes) => {
      const readable = asReadableUpload(upload(name), bytes);

      const now = await deckOf(readable.file.originalname, readable.contents);
      const onMain = await deckOf(nameFromContent(name, bytes), bytes);

      expect(readable.contents).toBe(bytes);
      expect(now).toEqual(onMain);
    }
  );
});
