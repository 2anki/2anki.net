import * as XLSX from 'xlsx';
import { sheetRows } from './tabularRows';

function seededSequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

const CELL_KINDS: ReadonlyArray<(next: () => number) => XLSX.CellObject> = [
  (next) => ({ t: 's', v: `text ${Math.floor(next() * 100)}` }),
  () => ({ t: 's', v: '' }),
  () => ({ t: 's', v: ' ' }),
  (next) => ({ t: 'n', v: Math.floor(next() * 1000) / 10 }),
  () => ({ t: 'n', v: 45000, z: 'yyyy-mm-dd' }),
  () => ({ t: 'n', v: 0.5, z: '0%' }),
  () => ({ t: 'b', v: true }),
  () => ({ t: 'e', v: 0x07 }),
  () => ({ t: 'e', v: 0x00 }),
  () => ({ t: 'z' }),
  () => ({ t: 's', v: 'cached', w: 'shown' }),
  () => ({ t: 'd', v: new Date(Date.UTC(2026, 0, 2)) }),
];

function generatedSheet(seed: number): XLSX.WorkSheet {
  const next = seededSequence(seed);
  const start = { r: Math.floor(next() * 3), c: Math.floor(next() * 3) };
  const end = {
    r: start.r + Math.floor(next() * 12),
    c: start.c + Math.floor(next() * 6),
  };
  const worksheet: XLSX.WorkSheet = {
    '!ref': XLSX.utils.encode_range({ s: start, e: end }),
  };
  for (let r = 0; r <= end.r + 2; r += 1) {
    for (let c = 0; c <= end.c + 2; c += 1) {
      if (next() < 0.55) continue;
      const kind = CELL_KINDS[Math.floor(next() * CELL_KINDS.length)];
      worksheet[XLSX.utils.encode_cell({ r, c })] = kind(next);
    }
  }
  return worksheet;
}

describe('sheetRows matches sheet_to_json without blank rows', () => {
  it.each(Array.from({ length: 300 }, (_, index) => index + 1))(
    'on generated sheet %i',
    (seed) => {
      const worksheet = generatedSheet(seed);

      expect(sheetRows(worksheet)).toStrictEqual(
        XLSX.utils.sheet_to_json(worksheet, {
          header: 1,
          raw: false,
          blankrows: false,
        })
      );
    }
  );
});
