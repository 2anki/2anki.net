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
  dataDescriptor?: boolean;
}

const DATA_DESCRIPTOR_FLAG = 0x0008;

function compressed(entry: HandBuiltEntry): Buffer {
  return (entry.method ?? 8) === 8
    ? zlib.deflateRawSync(entry.content)
    : entry.content;
}

// The local header, name, extra and data, then the data descriptor that
// streaming writers such as LibreOffice put after the data in place of the
// sizes they leave as 0 in the local header.
function localRecord(entry: HandBuiltEntry): Buffer {
  const data = compressed(entry);
  const name = Buffer.from(entry.name, 'latin1');
  const localExtra = entry.localExtra ?? Buffer.alloc(0);
  const declaredSize = entry.declaredSize ?? entry.content.length;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(entry.method ?? 8, 8);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(localExtra.length, 28);
  if (entry.dataDescriptor !== true) {
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declaredSize, 22);
    return Buffer.concat([local, name, localExtra, data]);
  }
  local.writeUInt16LE(DATA_DESCRIPTOR_FLAG, 6);
  const descriptor = Buffer.alloc(16);
  descriptor.writeUInt32LE(0x08074b50, 0);
  descriptor.writeUInt32LE(data.length, 8);
  descriptor.writeUInt32LE(declaredSize, 12);
  return Buffer.concat([local, name, localExtra, data, descriptor]);
}

function directoryRecord(entry: HandBuiltEntry, offset: number): Buffer {
  const name = Buffer.from(entry.name, 'latin1');
  const directoryExtra = entry.directoryExtra ?? Buffer.alloc(0);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  if (entry.dataDescriptor === true) {
    central.writeUInt16LE(DATA_DESCRIPTOR_FLAG, 8);
  }
  central.writeUInt16LE(entry.method ?? 8, 10);
  central.writeUInt32LE(compressed(entry).length, 20);
  central.writeUInt32LE(entry.declaredSize ?? entry.content.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt16LE(directoryExtra.length, 30);
  central.writeUInt32LE(offset, 42);
  return Buffer.concat([central, name, directoryExtra]);
}

function withDirectory(locals: Buffer[], directory: Buffer[]): Buffer {
  const localBytes = Buffer.concat(locals);
  const directoryBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_RECORD, 0);
  end.writeUInt16LE(directory.length, 8);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(localBytes.length, 16);
  return Buffer.concat([localBytes, directoryBytes, end]);
}

// A zip written field by field, for headers no zip library would write.
export function handBuiltZip(entries: HandBuiltEntry[]): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const record = localRecord(entry);
    locals.push(record);
    directory.push(directoryRecord(entry, offset));
    offset += record.length;
  }
  return withDirectory(locals, directory);
}

// `outer`'s local extra holds `inner`'s whole local record as an unknown
// extra field, and the directory lists both, so `inner`'s data sits inside
// `outer`'s and every byte of it is read for both entries.
export function entryInsideAnother(
  outer: HandBuiltEntry,
  inner: HandBuiltEntry
): Buffer {
  const innerRecord = localRecord(inner);
  const fieldHeader = Buffer.alloc(4);
  fieldHeader.writeUInt16LE(0x9999, 0);
  fieldHeader.writeUInt16LE(innerRecord.length, 2);
  const wrapping = {
    ...outer,
    localExtra: Buffer.concat([fieldHeader, innerRecord]),
  };
  const innerOffset = 30 + Buffer.byteLength(outer.name, 'latin1') + 4;
  return withDirectory(
    [localRecord(wrapping)],
    [directoryRecord(wrapping, 0), directoryRecord(inner, innerOffset)]
  );
}

export function workbookWithDataDescriptors(cardCount: number): Buffer {
  const parts = unzipSync(new Uint8Array(workbookOfCards(cardCount)));
  return handBuiltZip(
    Object.entries(parts).map(([name, content]) => ({
      name,
      content: Buffer.from(content),
      declaredSize: content.length,
      dataDescriptor: true,
    }))
  );
}

export function zip64SizesField(uncompressed: number, compressed: number) {
  const field = Buffer.alloc(20);
  field.writeUInt16LE(0x0001, 0);
  field.writeUInt16LE(16, 2);
  field.writeBigUInt64LE(BigInt(uncompressed), 4);
  field.writeBigUInt64LE(BigInt(compressed), 12);
  return field;
}

// A ZIP64 field that ends `payloadBytes` into its sizes, every byte 0xff.
export function zip64FieldCutShort(payloadBytes: number): Buffer {
  const field = Buffer.alloc(4 + payloadBytes, 0xff);
  field.writeUInt16LE(0x0001, 0);
  field.writeUInt16LE(payloadBytes, 2);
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
