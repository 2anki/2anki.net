import { zipSync, type Zippable } from 'fflate';

const END_RECORD = 0x06054b50;
const DIRECTORY_ENTRY_BYTES = 46;

function endRecordOffset(zip: Buffer): number {
  for (let at = zip.length - 22; at >= 0; at--) {
    if (zip.readUInt32LE(at) === END_RECORD) return at;
  }
  throw new Error('zipSync wrote no end record');
}

// A zip fflate writes, with every entry's inflated size rewritten to
// `declaredSize` in both its directory entry and its local header.
export function zipDeclaringInflatedSize(
  files: Zippable,
  declaredSize: number
): Buffer {
  const zip = Buffer.from(zipSync(files));
  const end = endRecordOffset(zip);
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    const localHeader = zip.readUInt32LE(at + 42);
    zip.writeUInt32LE(declaredSize, at + 24);
    zip.writeUInt32LE(declaredSize, localHeader + 22);
    at +=
      DIRECTORY_ENTRY_BYTES +
      zip.readUInt16LE(at + 28) +
      zip.readUInt16LE(at + 30) +
      zip.readUInt16LE(at + 32);
  }
  return zip;
}

// A copy of `zip` with the data of every entry named in `names` overwritten
// by bytes that do not decode as DEFLATE.
export function zipWithUndecodableEntries(
  zip: Buffer,
  names: string[]
): Buffer {
  const copy = Buffer.from(zip);
  const end = endRecordOffset(copy);
  const count = copy.readUInt16LE(end + 10);
  let at = copy.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    const nameLength = copy.readUInt16LE(at + 28);
    const name = copy.toString('utf8', at + 46, at + 46 + nameLength);
    const localHeader = copy.readUInt32LE(at + 42);
    const dataStart =
      localHeader +
      30 +
      copy.readUInt16LE(localHeader + 26) +
      copy.readUInt16LE(localHeader + 28);
    if (names.includes(name)) {
      copy.fill(0xff, dataStart, dataStart + copy.readUInt32LE(at + 20));
    }
    at +=
      DIRECTORY_ENTRY_BYTES +
      nameLength +
      copy.readUInt16LE(at + 30) +
      copy.readUInt16LE(at + 32);
  }
  return copy;
}
