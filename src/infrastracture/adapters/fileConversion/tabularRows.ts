import * as XLSX from 'xlsx';

import { refuseOversizedWorkbookArchive } from './workbookArchiveLimits';

export type TabularRow = unknown[];

const isTsvFile = (fileName: string): boolean => /\.tsv$/i.test(fileName);

function firstLineHoldsTab(bytes: Buffer): boolean {
  const newline = bytes.indexOf(0x0a);
  const firstLine = bytes.subarray(0, newline === -1 ? bytes.length : newline);
  return firstLine.includes(0x09);
}

// Closed set (trio decision, #3945): English plus the three locales with real
// upload traffic — de, es, pt. A pair only drops row 0 when BOTH words match
// exactly, so every addition slightly widens the false-drop surface; extend on
// traffic evidence, not preemptively.
const FIELD_HEADER_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['front', 'back'],
  ['question', 'answer'],
  ['term', 'definition'],
  ['vorderseite', 'rückseite'],
  ['frage', 'antwort'],
  ['begriff', 'definition'],
  ['anverso', 'reverso'],
  ['pregunta', 'respuesta'],
  ['término', 'definición'],
  ['frente', 'verso'],
  ['pergunta', 'resposta'],
  ['termo', 'definição'],
];

export interface FieldColumns {
  frontIndex: number;
  backIndex: number;
}

export function cellText(cell: unknown): string {
  return cell == null ? '' : String(cell);
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export interface SheetRows {
  name: string;
  rows: TabularRow[];
}

// SheetJS keeps a UTF-8 byte order mark inside the first cell and, for a
// text file, guesses the separator by counting characters, so a .tsv whose
// cells hold commas splits on the commas. A .tsv whose first line holds a
// tab is read with the tab fixed as the separator (a mislabeled comma file
// keeps the guess); the mark is stripped for every text file.
function withoutByteOrderMark(buffer: Buffer): Buffer {
  return buffer.subarray(0, 3).equals(UTF8_BOM) ? buffer.subarray(3) : buffer;
}

function readWorkbook(buffer: Buffer, fileName: string): XLSX.WorkBook {
  const bytes = withoutByteOrderMark(buffer);
  if (startsWithZipSignature(bytes)) refuseOversizedWorkbookArchive(bytes);
  return XLSX.read(bytes, {
    type: 'buffer',
    codepage: 65001,
    ...(isTsvFile(fileName) && firstLineHoldsTab(bytes) ? { FS: '\t' } : {}),
  });
}

// With header: 1 SheetJS emits a row for every line of the sheet's declared
// range, filled or not, and a sheet formatted down to its last row declares
// over a million: an 11 KB workbook became 132 MB of empty cards and ran the
// conversion out of memory. Blank rows never made a card, so they are skipped
// here rather than carried through the parser. SheetJS still visits every cell
// of the declared range, so a small sheet declared (or holding one cell) at the
// last column took hours of CPU. The rows are built from the cells the file
// stores instead, each converted by SheetJS on its own so its text matches
// what sheet_to_json gives, at its column offset from the range start.
const SHEET_ROW_OPTIONS = { header: 1, raw: false } as const;
const SINGLE_CELL = 'A1';

function convertedCell(cell: XLSX.CellObject): TabularRow {
  const [row] = XLSX.utils.sheet_to_json<TabularRow>(
    { '!ref': SINGLE_CELL, [SINGLE_CELL]: cell },
    { ...SHEET_ROW_OPTIONS, blankrows: true }
  );
  return row;
}

export function sheetRows(worksheet: XLSX.WorkSheet): TabularRow[] {
  const declared = worksheet['!ref'];
  if (declared == null || worksheet['!data'] != null) {
    return XLSX.utils.sheet_to_json<TabularRow>(worksheet, {
      ...SHEET_ROW_OPTIONS,
      blankrows: false,
    });
  }
  const range = XLSX.utils.decode_range(declared);
  const rows = new Map<number, TabularRow>();
  const rowsWithText = new Set<number>();
  for (const address of Object.keys(worksheet)) {
    if (address.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(address);
    const insideRange =
      r >= range.s.r && r <= range.e.r && c >= range.s.c && c <= range.e.c;
    if (!insideRange || XLSX.utils.encode_cell({ r, c }) !== address) continue;
    const converted = convertedCell(worksheet[address]);
    if (!(0 in converted)) continue;
    const row = rows.get(r) ?? [];
    row[c - range.s.c] = converted[0];
    rows.set(r, row);
    if (converted[0] != null) rowsWithText.add(r);
  }
  return [...rowsWithText]
    .sort((a, b) => a - b)
    .map((r) => rows.get(r) as TabularRow);
}

const LESS_THAN = 0x3c;
const LEADING_WHITESPACE = new Set([0x20, 0x0a, 0x0d]);
const TEXT_GUARD = 'x';
const MARKUP_DOCUMENT =
  /^<(\?xml|!doctype|!--|html\b|head\b|body\b|meta\b|style\b|script\b|table\b|([\w-]+:)?workbook\b)/i;

function withoutLeadingWhitespace(bytes: Buffer): Buffer {
  let start = 0;
  while (LEADING_WHITESPACE.has(bytes[start])) start += 1;
  return bytes.subarray(start);
}

function firstSheetRows(workbook: XLSX.WorkBook): TabularRow[] {
  return sheetRows(workbook.Sheets[workbook.SheetNames[0]]);
}

// A file saved under a text name that SheetJS opens as a workbook: an XML or
// HTML document, or a zip archive. It reads the ones holding a table and throws
// on the rest; those have no rows to offer, and the empty deck that follows
// says so better than its internal error would.
function rowsFromMislabeledWorkbook(
  bytes: Buffer,
  fileName: string,
  contents: 'markup document' | 'zip archive'
): TabularRow[] {
  try {
    return firstSheetRows(readWorkbook(bytes, fileName));
  } catch (error) {
    console.warn(`[csv] ${contents} has no readable table`, {
      kind: (error as Error).name,
    });
    return [];
  }
}

const ZIP_SIGNATURE_LETTERS = Buffer.from('PK');
const HIGHEST_ZIP_RECORD_BYTE = 0x08;

// The same four bytes SheetJS looks at before it opens its input as a zip.
function startsWithZipSignature(bytes: Buffer): boolean {
  return (
    bytes.subarray(0, 2).equals(ZIP_SIGNATURE_LETTERS) &&
    bytes[2] <= HIGHEST_ZIP_RECORD_BYTE &&
    bytes[3] <= HIGHEST_ZIP_RECORD_BYTE
  );
}

export function opensAsZipArchive(buffer: Buffer): boolean {
  return startsWithZipSignature(withoutByteOrderMark(buffer));
}

// SheetJS reads any input opening with "<" as an XML or HTML workbook, once it
// has skipped whitespace, so a CSV whose first cell held a tag came back with
// no rows or threw. A guard letter sends it down the delimited path instead.
function rowsFromTextOpeningWithTag(
  bytes: Buffer,
  fileName: string
): TabularRow[] {
  const guarded = Buffer.concat([Buffer.from(TEXT_GUARD), bytes]);
  const [first, ...rest] = firstSheetRows(readWorkbook(guarded, fileName));
  const [cell, ...cells] = first;
  return [[cellText(cell).slice(TEXT_GUARD.length), ...cells], ...rest];
}

const MAX_INSPECTED_LINE_BYTES = 64 * 1024;
const OPENS_A_TAG = /[a-z/!?]/i;

// One pass, because the line is uploaded content: a pattern over it would let
// a line of unclosed "<" take minutes.
function hasSeparatorOutsideTags(line: string): boolean {
  let insideTag = false;
  let separatorInOpenTag = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const isSeparator = char === ',' || char === ';' || char === '\t';
    if (insideTag) {
      insideTag = char !== '>';
      separatorInOpenTag = insideTag && (separatorInOpenTag || isSeparator);
    } else if (char === '<' && OPENS_A_TAG.test(line[index + 1] ?? '')) {
      insideTag = true;
    } else if (isSeparator) {
      return true;
    }
  }
  // A tag that never closes was not a tag, so what it swallowed still counts.
  return separatorInOpenTag;
}

// A delimiter outside the tags on the first line is what separates a row like
// <div>Front</div>,Back from a document that merely opens with a <div>.
function opensWithDelimitedRow(bytes: Buffer): boolean {
  const newline = bytes.indexOf(0x0a);
  const firstLine = bytes
    .subarray(0, newline === -1 ? bytes.length : newline)
    .subarray(0, MAX_INSPECTED_LINE_BYTES)
    .toString('latin1');
  return !MARKUP_DOCUMENT.test(firstLine) && hasSeparatorOutsideTags(firstLine);
}

export function rowsFromBuffer(buffer: Buffer, fileName = ''): TabularRow[] {
  if (opensAsZipArchive(buffer)) {
    return rowsFromMislabeledWorkbook(buffer, fileName, 'zip archive');
  }
  const bytes = withoutLeadingWhitespace(withoutByteOrderMark(buffer));
  if (bytes[0] !== LESS_THAN) {
    return firstSheetRows(readWorkbook(buffer, fileName));
  }
  return opensWithDelimitedRow(bytes)
    ? rowsFromTextOpeningWithTag(bytes, fileName)
    : rowsFromMislabeledWorkbook(bytes, fileName, 'markup document');
}

// SheetJS keeps hidden and very hidden sheets in SheetNames, marking them in
// the parallel Workbook.Sheets array with Hidden === 1 (hidden) or 2 (very
// hidden). Those are lookup tables and helper tabs the author hid on purpose,
// so converting them turns junk rows into cards counted against the free limit.
function visibleSheetNames(workbook: XLSX.WorkBook): string[] {
  const properties = workbook.Workbook?.Sheets;
  return workbook.SheetNames.filter(
    (_name, index) => (properties?.[index]?.Hidden ?? 0) === 0
  );
}

export function sheetsFromBuffer(buffer: Buffer, fileName = ''): SheetRows[] {
  const workbook = readWorkbook(buffer, fileName);
  return visibleSheetNames(workbook).map((name) => ({
    name,
    rows: sheetRows(workbook.Sheets[name]),
  }));
}

export function detectFieldColumns(row: TabularRow): FieldColumns | null {
  const normalized = row.map((cell) => cellText(cell).trim().toLowerCase());
  for (const [frontName, backName] of FIELD_HEADER_PAIRS) {
    const frontIndex = normalized.indexOf(frontName);
    const backIndex = normalized.indexOf(backName);
    if (frontIndex !== -1 && backIndex !== -1) {
      return { frontIndex, backIndex };
    }
  }
  return null;
}
