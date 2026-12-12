import { vi } from 'vitest';
import type { UploadedFile } from '../storage/types';
import { nameFromContent } from '../storage/sniffUpload';
import { asReadableUpload, rtfEntryAsText } from './readableUpload';

function upload(originalname: string): UploadedFile {
  return { originalname, size: 10, key: 'k' } as unknown as UploadedFile;
}

const TEXT =
  'front\tback\nMitosis\tZellteilung\n細胞分裂\tcell division\nкошка\tcat 🐈\r\n';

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

function seededBytes(seed: number, length: number): Buffer {
  const bytes = Buffer.alloc(length);
  let state = seed;
  for (let index = 0; index < length; index += 1) {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    bytes[index] = state >>> 16;
  }
  return bytes;
}

const NOT_CLEAN_UTF16: readonly (readonly [string, Buffer])[] = [
  [
    'an odd length after FF FE',
    Buffer.concat([utf16le('a,b\n'), Buffer.from([0x63])]),
  ],
  [
    'an odd length after FE FF',
    Buffer.concat([utf16be('a,b\n'), Buffer.from([0x63])]),
  ],
  ['a lone high surrogate, little-endian', utf16le('a,\uD83D\n')],
  ['a lone low surrogate, big-endian', utf16be('a,\uDC08\n')],
  [
    'a UTF-32LE mark and body',
    Buffer.from([0xff, 0xfe, 0, 0, 0x61, 0, 0, 0, 0x0a, 0, 0, 0]),
  ],
  ['a U+0000 code unit', utf16le('a,b\u0000\nc,d\n')],
  [
    'FF FE before ASCII rows with no 0x00 byte',
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b\nc,d\n')]),
  ],
  [
    'FE FF before UTF-8 rows with no 0x00 byte',
    Buffer.concat([
      Buffer.from([0xfe, 0xff]),
      Buffer.from('Ärger,трудность\n細胞,cell\n'),
    ]),
  ],
  ['no ASCII character at all', utf16le('細胞分裂')],
  ['FF FE alone, odd length', Buffer.from([0xff, 0xfe, 0x41])],
  ['a marked file over 16 MB', utf16le('a'.repeat(8 * 1024 * 1024))],
];

describe('asReadableUpload', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('turns an RTF upload into the plain-text upload of its words', () => {
    const { file, contents } = asReadableUpload(
      upload('Biology.RTF'),
      Buffer.from('{\\rtf1 Mitosis\\tab cell division\\par}', 'latin1')
    );

    expect(file.originalname).toBe('Biology.txt');
    expect(contents.toString()).toBe('Mitosis\tcell division');
  });

  it('passes every other upload through untouched', () => {
    const original = upload('notes.md');
    const contents = Buffer.from('# hi');

    expect(asReadableUpload(original, contents)).toEqual({
      file: original,
      contents,
    });
  });

  it.each([
    ['little-endian', utf16le],
    ['big-endian', utf16be],
  ])(
    'reads %s UTF-16 behind its mark as UTF-8 text in every text type',
    (_order, encode) => {
      for (const name of [
        'a.txt',
        'a.csv',
        'a.tsv',
        'a.md',
        'a.html',
        'A.TXT',
      ]) {
        const original = upload(name);

        const readable = asReadableUpload(original, encode(TEXT));

        expect(readable.file).toBe(original);
        expect(readable.contents).toEqual(Buffer.from(TEXT, 'utf8'));
      }
    }
  );

  it('logs each UTF-16 file it reads as UTF-8 with its byte order and size', () => {
    asReadableUpload(upload('a.csv'), utf16be(TEXT));

    expect(console.info).toHaveBeenCalledWith(
      '[upload] read a UTF-16 text file as UTF-8',
      { byteOrder: 'utf-16be', bytes: utf16be(TEXT).byteLength }
    );
  });

  describe('reads everything else exactly as main does: the same name and the very same bytes', () => {
    const shapes: (readonly [string, string, Buffer])[] = [
      ...NOT_CLEAN_UTF16.map(
        ([label, bytes]) => [`a .csv with ${label}`, 'a.csv', bytes] as const
      ),
      ['UTF-8 text', 'a.csv', Buffer.from(TEXT, 'utf8')],
      [
        'UTF-8 behind its mark',
        'a.txt',
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(TEXT)]),
      ],
      ['UTF-16 without a mark', 'a.txt', Buffer.from(TEXT, 'utf16le')],
      ['Latin-1 text', 'a.tsv', Buffer.from('café\tthé\n', 'latin1')],
      ['an empty file', 'a.txt', Buffer.alloc(0)],
      ['UTF-16 in an .xml', 'deck.xml', utf16le('<deck name="d"></deck>')],
      ['UTF-16 in a .json', 'map.json', utf16le('{"a":1}')],
      ['UTF-16 in an .opml', 'map.opml', utf16le('<opml></opml>')],
      ['UTF-16 in a .htm', 'page.htm', utf16le('<p>hi</p>')],
      ['UTF-16 in a .pdf name', 'a.pdf', utf16le(TEXT)],
      ['UTF-16 with no extension', 'notes', utf16le(TEXT)],
      ['UTF-16 under an unknown extension', 'notes.v2', utf16le(TEXT)],
      ...Array.from({ length: 20 }, (_, seed) => {
        const bytes = seededBytes(seed + 1, 65 + seed * 2);
        bytes[0] = 0xff;
        bytes[1] = 0xfe;
        return [
          `odd-length seeded bytes ${seed} behind FF FE`,
          'a.txt',
          bytes,
        ] as const;
      }),
      ...Array.from({ length: 20 }, (_, seed) => {
        const bytes = Buffer.from(
          seededBytes(seed + 101, 64 + seed * 2).map((byte) => byte || 0x20)
        );
        bytes[0] = 0xff;
        bytes[1] = 0xfe;
        return [
          `even-length seeded bytes ${seed} with no 0x00 byte behind FF FE`,
          'a.csv',
          bytes,
        ] as const;
      }),
    ];

    it.each(shapes)('%s', (_label, name, bytes) => {
      const original = upload(name);

      const readable = asReadableUpload(original, bytes);

      expect(readable.contents).toBe(bytes);
      expect(readable.file.originalname).toBe(nameFromContent(name, bytes));
      expect(console.info).not.toHaveBeenCalled();
    });
  });
});

describe('rtfEntryAsText', () => {
  it('renames a zip entry to .txt and reads its words', () => {
    expect(
      rtfEntryAsText(
        'notes/week1.rtf',
        new TextEncoder().encode('{\\rtf1 Q\\tab A\\par}')
      )
    ).toEqual({ name: 'notes/week1.txt', contents: 'Q\tA' });
  });
});
