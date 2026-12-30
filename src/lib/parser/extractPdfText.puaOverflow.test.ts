import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { vi, type MockInstance } from 'vitest';
import { extractPdfText, type ExtractPdfTextOptions } from './extractPdfText';

const PUA_WARNING = 'Ran out of space in font private use area.';
const PRIVATE_USE_AREA_SLOTS = 0xf8ff - 0xe000 + 1;
const OVERFLOWING_GLYPHS = 100;
const SYMBOLIC_FONT_FLAG = 4;

function uint16(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16BE(value);
  return bytes;
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function padTo4(table: Buffer): Buffer {
  const padding = (4 - (table.length % 4)) % 4;
  return Buffer.concat([table, Buffer.alloc(padding)]);
}

function headTable(): Buffer {
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt32BE(0x5f0f3cf5, 12);
  head.writeUInt16BE(1000, 18);
  head.writeInt16BE(500, 40);
  head.writeInt16BE(700, 42);
  head.writeInt16BE(1, 50);
  return head;
}

function hheaTable(): Buffer {
  const hhea = Buffer.alloc(36);
  hhea.writeUInt32BE(0x00010000, 0);
  hhea.writeInt16BE(800, 4);
  hhea.writeInt16BE(-200, 6);
  hhea.writeUInt16BE(500, 10);
  hhea.writeUInt16BE(1, 34);
  return hhea;
}

// One contour of one on-curve point with one-byte x and y: the smallest glyph
// pdf.js keeps (a glyph with no coordinates is dropped as missing).
const ONE_POINT_GLYPH = Buffer.from([
  0, 1, 0, 0, 0, 0, 1, 244, 2, 188, 0, 0, 0, 0, 0x07, 10, 10, 0, 0, 0,
]);

function trueTypeFont(glyphCount: number): Buffer {
  const loca = Buffer.concat(
    Array.from({ length: glyphCount + 1 }, (_, i) =>
      uint32(i * ONE_POINT_GLYPH.length)
    )
  );
  const glyf = Buffer.concat(
    Array.from({ length: glyphCount }, () => ONE_POINT_GLYPH)
  );
  const tables: Array<[string, Buffer]> = [
    ['glyf', glyf],
    ['head', headTable()],
    ['hhea', hheaTable()],
    ['hmtx', Buffer.concat([uint16(500), uint16(0)])],
    ['loca', loca],
    ['maxp', Buffer.concat([uint32(0x00005000), uint16(glyphCount)])],
  ];
  const directoryLength = 12 + tables.length * 16;
  const records: Buffer[] = [];
  const bodies: Buffer[] = [];
  let offset = directoryLength;
  for (const [tag, data] of tables) {
    records.push(
      Buffer.concat([
        Buffer.from(tag, 'latin1'),
        uint32(0),
        uint32(offset),
        uint32(data.length),
      ])
    );
    const body = padTo4(data);
    bodies.push(body);
    offset += body.length;
  }
  return Buffer.concat([
    uint32(0x00010000),
    uint16(tables.length),
    uint16(64),
    uint16(2),
    uint16(tables.length * 16 - 64),
    ...records,
    ...bodies,
  ]);
}

function serializePdf(objects: Buffer[]): Buffer {
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  let offset = chunks[0].length;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    const head = Buffer.from(`${i + 1} 0 obj\n`);
    const tail = Buffer.from('\nendobj\n');
    offsets.push(offset);
    chunks.push(head, body, tail);
    offset += head.length + body.length + tail.length;
  });
  const xref = offsets
    .map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)
    .join('');
  chunks.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`
    )
  );
  return Buffer.concat(chunks);
}

function streamObject(data: Buffer, dictionary = ''): Buffer {
  return Buffer.concat([
    Buffer.from(`<< ${dictionary} /Length ${data.length} >>\nstream\n`),
    data,
    Buffer.from('\nendstream'),
  ]);
}

function identityHex(text: string): string {
  return [...text]
    .map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0'))
    .join('');
}

const FONT_LINE = 'Overflowing font text';
const PLAIN_LINE = 'A plain Helvetica sentence on the same page';

// A symbolic CID font with no ToUnicode remaps every glyph into the private
// use area, so a font with more glyphs than the area holds overflows it.
function pdfWithOverflowingFont(): Buffer {
  const font = trueTypeFont(PRIVATE_USE_AREA_SLOTS + OVERFLOWING_GLYPHS);
  const content = [
    `BT /F0 12 Tf 50 700 Td <${identityHex(FONT_LINE)}> Tj ET`,
    `BT /F1 12 Tf 50 650 Td (${PLAIN_LINE}) Tj ET`,
  ].join('\n');
  return serializePdf([
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F0 5 0 R /F1 9 0 R >> >> /Contents 4 0 R >>'
    ),
    streamObject(Buffer.from(content)),
    Buffer.from(
      '<< /Type /Font /Subtype /Type0 /BaseFont /PuaOverflow /Encoding /Identity-H /DescendantFonts [6 0 R] >>'
    ),
    Buffer.from(
      '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /PuaOverflow /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 500 >>'
    ),
    Buffer.from(
      `<< /Type /FontDescriptor /FontName /PuaOverflow /Flags ${SYMBOLIC_FONT_FLAG} /FontBBox [0 0 500 700] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 8 0 R >>`
    ),
    streamObject(font, `/Length1 ${font.length}`),
    Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
  ]);
}

// pdf.js keeps its worker's verbosity for the whole process, so each entry is
// read in a Node process of its own: a quiet run cannot borrow another's setup.
function puaWarningsInFreshProcess(
  pdfPath: string,
  options: ExtractPdfTextOptions
): number {
  const script = `
    const fs = require('fs');
    let warnings = 0;
    console.info = () => {};
    console.log = (...args) => {
      if (args.map(String).join(' ').includes(${JSON.stringify(PUA_WARNING)})) warnings += 1;
    };
    const { extractPdfText } = require(${JSON.stringify(path.join(__dirname, 'extractPdfText.ts'))});
    extractPdfText(fs.readFileSync(${JSON.stringify(pdfPath)}), ${JSON.stringify(options)}).then((r) => {
      process.stdout.write('PUA_WARNINGS=' + warnings + ' PAGES=' + r.pageCount);
    });
  `;
  const run = spawnSync(
    process.execPath,
    ['--require', 'tsx/cjs', '-e', script],
    { encoding: 'utf8', timeout: 90000 }
  );
  const match = /PUA_WARNINGS=(\d+) PAGES=1/.exec(run.stdout);
  if (match == null) {
    throw new Error(`extraction did not finish: ${run.stderr}`);
  }
  return Number(match[1]);
}

describe('extractPdfText with a font that overflows the private use area', () => {
  let dir: string;
  let pdfPath: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-pua-overflow-'));
    pdfPath = path.join(dir, 'pua-overflow.pdf');
    fs.writeFileSync(pdfPath, pdfWithOverflowingFont());
  });

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it.each<[string, ExtractPdfTextOptions]>([
    ['a conversion', {}],
    ['an AI preview (first 5 pages)', { maxPages: 5 }],
    ['a password retry', { credential: 'retry-password' }],
  ])(
    'logs the private use area warning at most once for %s',
    (_entry, options) => {
      expect(puaWarningsInFreshProcess(pdfPath, options)).toBeLessThanOrEqual(
        1
      );
    }
  );

  it('reads the same text from the overflowing font and the plain one', async () => {
    const infoSpy: MockInstance = vi
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    try {
      const result = await extractPdfText(pdfWithOverflowingFont());

      expect(result.pageCount).toBe(1);
      expect(result.pages.map((page) => page.text)).toEqual([
        `${FONT_LINE}\n${PLAIN_LINE}`,
      ]);
    } finally {
      infoSpy.mockRestore();
    }
  });
});
