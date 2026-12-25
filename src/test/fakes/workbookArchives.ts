import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import * as XLSX from 'xlsx';
import zlib from 'zlib';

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

export interface HandBuiltEntry {
  name: string;
  content: Buffer;
  method?: number;
  declaredSize?: number;
  localExtra?: Buffer;
  directoryExtra?: Buffer;
}

// A zip written field by field, for headers no zip library would write.
export function handBuiltZip(entries: HandBuiltEntry[]): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 8;
    const data =
      method === 8 ? zlib.deflateRawSync(entry.content) : entry.content;
    const name = Buffer.from(entry.name, 'latin1');
    const localExtra = entry.localExtra ?? Buffer.alloc(0);
    const directoryExtra = entry.directoryExtra ?? Buffer.alloc(0);
    const declaredSize = entry.declaredSize ?? entry.content.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declaredSize, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(declaredSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(directoryExtra.length, 30);
    central.writeUInt32LE(offset, 42);
    const record = Buffer.concat([local, name, localExtra, data]);
    locals.push(record);
    directory.push(Buffer.concat([central, name, directoryExtra]));
    offset += record.length;
  }
  const directoryBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_RECORD, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directoryBytes, end]);
}

export function zip64SizesField(uncompressed: number, compressed: number) {
  const field = Buffer.alloc(20);
  field.writeUInt16LE(0x0001, 0);
  field.writeUInt16LE(16, 2);
  field.writeBigUInt64LE(BigInt(uncompressed), 4);
  field.writeBigUInt64LE(BigInt(compressed), 12);
  return field;
}

export function withEndRecordCutShort(zip: Buffer, keptBytes: number): Buffer {
  return zip.subarray(0, endRecordOffset(zip) + keptBytes);
}

export function withLocalHeaderPastEnd(zip: Buffer, bytesBeforeEnd: number) {
  const copy = Buffer.from(zip);
  const end = endRecordOffset(copy);
  copy.writeUInt32LE(
    copy.length - bytesBeforeEnd,
    copy.readUInt32LE(end + 16) + 42
  );
  return copy;
}
