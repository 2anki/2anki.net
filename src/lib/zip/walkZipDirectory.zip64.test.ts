import { readZipDirectory } from './walkZipDirectory';

const DIRECTORY_ENTRY = 0x02014b50;
const END_RECORD = 0x06054b50;
const UNSET_32 = 0xffffffff;

interface DirectoryFields {
  originalSize: number;
  compressedSize: number;
  localHeaderOffset: number;
}

type FieldName = keyof DirectoryFields;

const ZIP64_ORDER: FieldName[] = [
  'originalSize',
  'compressedSize',
  'localHeaderOffset',
];

// A directory of one entry whose `unset` fields read 0xFFFFFFFF and carry
// their values in a zip64 extra field, in APPNOTE order; the rest keep their
// values in the 32-bit fields. No entry data: only the directory is read.
function directoryWithZip64Fields(
  fields: DirectoryFields,
  unset: FieldName[]
): Buffer {
  const name = Buffer.from('page.md');
  const flagged = ZIP64_ORDER.filter((field) => unset.includes(field));
  const extra = Buffer.alloc(4 + 8 * flagged.length);
  extra.writeUInt16LE(0x0001, 0);
  extra.writeUInt16LE(8 * flagged.length, 2);
  flagged.forEach((field, index) => {
    extra.writeBigUInt64LE(BigInt(fields[field]), 4 + 8 * index);
  });
  const field32 = (field: FieldName) =>
    unset.includes(field) ? UNSET_32 : fields[field];
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(DIRECTORY_ENTRY, 0);
  entry.writeUInt32LE(field32('compressedSize'), 20);
  entry.writeUInt32LE(field32('originalSize'), 24);
  entry.writeUInt16LE(name.length, 28);
  entry.writeUInt16LE(extra.length, 30);
  entry.writeUInt32LE(field32('localHeaderOffset'), 42);
  const directory = Buffer.concat([entry, name, extra]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_RECORD, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(0, 16);
  return Buffer.concat([directory, end]);
}

describe('readZipDirectory zip64 extra fields', () => {
  it('reads each unset field from its own zip64 slot', () => {
    const fields = {
      originalSize: 7000,
      compressedSize: 300,
      localHeaderOffset: 40,
    };

    expect(
      readZipDirectory(directoryWithZip64Fields(fields, ZIP64_ORDER))
    ).toMatchObject([fields]);
  });

  it('reads only the offset from the extra field when only the offset is unset', () => {
    const fields = {
      originalSize: 7000,
      compressedSize: 300,
      localHeaderOffset: 40,
    };

    expect(
      readZipDirectory(directoryWithZip64Fields(fields, ['localHeaderOffset']))
    ).toMatchObject([fields]);
  });

  it('reads the compressed size from the first slot when the original size is set', () => {
    const fields = {
      originalSize: 7000,
      compressedSize: 300,
      localHeaderOffset: 40,
    };

    expect(
      readZipDirectory(
        directoryWithZip64Fields(fields, [
          'compressedSize',
          'localHeaderOffset',
        ])
      )
    ).toMatchObject([fields]);
  });
});
