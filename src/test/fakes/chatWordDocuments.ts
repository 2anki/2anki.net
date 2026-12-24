import { Deflate, Zip, ZipDeflate, strToU8 } from 'fflate';

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const PACKAGE_RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

const BODY_OPEN = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>`;
const BODY_CLOSE = '</w:t></w:r></w:p></w:body></w:document>';

interface WordPart {
  name: string;
  text: string;
}

function packageParts(bodyText: string): WordPart[] {
  return [
    { name: '[Content_Types].xml', text: CONTENT_TYPES },
    { name: '_rels/.rels', text: PACKAGE_RELS },
    { name: 'word/document.xml', text: `${BODY_OPEN}${bodyText}${BODY_CLOSE}` },
  ];
}

function streamedZipOf(parts: WordPart[]): Buffer {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((err, chunk) => {
    if (err) throw err;
    chunks.push(chunk);
  });
  for (const part of parts) {
    const entry = new ZipDeflate(part.name);
    zip.add(entry);
    entry.push(strToU8(part.text), true);
  }
  zip.end();
  return Buffer.concat(chunks);
}

export function wordDocumentWithText(text: string): Buffer {
  return streamedZipOf(packageParts(text));
}

export function wordDocumentWithEntryNamed(name: string, text: string): Buffer {
  return streamedZipOf([{ name, text: '<extra/>' }, ...packageParts(text)]);
}

const LOCAL_HEADER = 0x04034b50;
const DIRECTORY_ENTRY = 0x02014b50;
const END_RECORD = 0x06054b50;
const DEFLATED = 8;
const FILL_CHUNK_BYTES = 1024 * 1024;

function deflated(write: (push: (bytes: Uint8Array) => void) => void) {
  const chunks: Uint8Array[] = [];
  const deflater = new Deflate({ level: 6 }, (chunk) => chunks.push(chunk));
  write((bytes) => deflater.push(bytes));
  deflater.push(new Uint8Array(0), true);
  return Buffer.concat(chunks);
}

function deflatedBodyOf(inflatedBytes: number): Buffer {
  const fill = new Uint8Array(FILL_CHUNK_BYTES).fill(0x61);
  return deflated((push) => {
    push(strToU8(BODY_OPEN));
    for (let left = inflatedBytes; left > 0; left -= FILL_CHUNK_BYTES) {
      push(fill.subarray(0, Math.min(left, FILL_CHUNK_BYTES)));
    }
    push(strToU8(BODY_CLOSE));
  });
}

interface RawEntry {
  name: Buffer;
  compressed: Buffer;
  declaredBytes: number;
}

function localRecordOf(entry: RawEntry): Buffer {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_HEADER, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(DEFLATED, 8);
  header.writeUInt32LE(entry.compressed.length, 18);
  header.writeUInt32LE(entry.declaredBytes, 22);
  header.writeUInt16LE(entry.name.length, 26);
  return Buffer.concat([header, entry.name, entry.compressed]);
}

function directoryRecordOf(entry: RawEntry, localOffset: number): Buffer {
  const record = Buffer.alloc(46);
  record.writeUInt32LE(DIRECTORY_ENTRY, 0);
  record.writeUInt16LE(20, 4);
  record.writeUInt16LE(20, 6);
  record.writeUInt16LE(DEFLATED, 10);
  record.writeUInt32LE(entry.compressed.length, 20);
  record.writeUInt32LE(entry.declaredBytes, 24);
  record.writeUInt16LE(entry.name.length, 28);
  record.writeUInt32LE(localOffset, 42);
  return Buffer.concat([record, entry.name]);
}

function rawEntryOf(part: WordPart): RawEntry {
  return {
    name: Buffer.from(part.name),
    compressed: deflated((push) => push(strToU8(part.text))),
    declaredBytes: Buffer.byteLength(part.text),
  };
}

export function wordDocumentInflatingPastItsDeclaredSize(
  inflatedBytes: number,
  declaredBytes = 1024
): Buffer {
  const entries: RawEntry[] = [
    rawEntryOf({ name: '[Content_Types].xml', text: CONTENT_TYPES }),
    rawEntryOf({ name: '_rels/.rels', text: PACKAGE_RELS }),
    {
      name: Buffer.from('word/document.xml'),
      compressed: deflatedBodyOf(inflatedBytes),
      declaredBytes,
    },
  ];
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const local = localRecordOf(entry);
    directory.push(directoryRecordOf(entry, offset));
    locals.push(local);
    offset += local.length;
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
