import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import * as XLSX from 'xlsx';

const END_RECORD = 0x06054b50;
const DIRECTORY_ENTRY_BYTES = 46;

export function workbookOfCards(cardCount: number): Buffer {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet(
      Array.from({ length: cardCount }, (_, index) => [
        `question ${index}`,
        `answer ${index}`,
      ])
    ),
    'Sheet1'
  );
  return XLSX.write(workbook, {
    type: 'buffer',
    bookType: 'xlsx',
    compression: true,
  });
}

export function workbookWithParts(cardCount: number, extra: Zippable): Buffer {
  const parts: Zippable = {
    ...unzipSync(new Uint8Array(workbookOfCards(cardCount))),
    ...extra,
  };
  return Buffer.from(zipSync(parts));
}

export function workbookWithEmptyParts(
  cardCount: number,
  emptyParts: number
): Buffer {
  const extra: Zippable = {};
  for (let index = 0; index < emptyParts; index++) {
    extra[`xl/media/empty${index}.bin`] = strToU8('');
  }
  return workbookWithParts(cardCount, extra);
}

function endRecordOffset(zip: Buffer): number {
  for (let at = zip.length - 22; at >= 0; at--) {
    if (zip.readUInt32LE(at) === END_RECORD) return at;
  }
  throw new Error('the zip has no end record');
}

// A copy of `zip` whose directory lists the entry `name` `times` more times,
// every copy pointing at the same compressed data, so a reader that inflates
// each listed entry inflates that data `times` + 1 times.
export function withDirectoryEntryRepeated(
  zip: Buffer,
  name: string,
  times: number
): Buffer {
  const end = endRecordOffset(zip);
  const count = zip.readUInt16LE(end + 10);
  const directoryStart = zip.readUInt32LE(end + 16);
  let at = directoryStart;
  let repeated: Buffer | null = null;
  for (let index = 0; index < count; index++) {
    const nameLength = zip.readUInt16LE(at + 28);
    const entryBytes =
      DIRECTORY_ENTRY_BYTES +
      nameLength +
      zip.readUInt16LE(at + 30) +
      zip.readUInt16LE(at + 32);
    const entryName = zip.toString('utf8', at + 46, at + 46 + nameLength);
    if (entryName === name) repeated = zip.subarray(at, at + entryBytes);
    at += entryBytes;
  }
  if (repeated == null) throw new Error(`the zip has no entry ${name}`);
  const endRecord = Buffer.from(zip.subarray(end));
  const total = count + times;
  endRecord.writeUInt16LE(total, 8);
  endRecord.writeUInt16LE(total, 10);
  endRecord.writeUInt32LE(
    endRecord.readUInt32LE(12) + repeated.length * times,
    12
  );
  return Buffer.concat([
    zip.subarray(0, end),
    ...Array.from({ length: times }, () => repeated as Buffer),
    endRecord,
  ]);
}
