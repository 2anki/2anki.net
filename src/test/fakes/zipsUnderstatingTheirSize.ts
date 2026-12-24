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
