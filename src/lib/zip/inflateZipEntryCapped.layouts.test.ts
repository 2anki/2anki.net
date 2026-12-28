import { strToU8, Zip, ZipDeflate } from 'fflate';

import {
  inflateZipEntriesCapped,
  type InflateAllowance,
} from './inflateZipEntryCapped';
import { readZipDirectory } from './walkZipDirectory';
import { storedZipWithZip64DirectoryFields } from '../../test/fakes/zip64DirectoryZips';

const CAP = 256 * 1024;
const DATA_DESCRIPTOR_FLAG = 0x0008;

function roomyAllowance(): InflateAllowance {
  let remaining = 4 * CAP;
  return {
    get spent() {
      return remaining <= 0;
    },
    get entryLimit() {
      return Math.min(CAP, remaining);
    },
    charge(cost: number) {
      remaining -= cost;
    },
  };
}

async function readTexts(zip: Buffer): Promise<[string, string][]> {
  const texts: [string, string][] = [];
  await inflateZipEntriesCapped(
    zip,
    () => true,
    roomyAllowance(),
    async (name, bytes) => {
      texts.push([name, Buffer.from(bytes).toString()]);
      return 'continue';
    }
  );
  return texts;
}

function streamedZip(pages: Record<string, string>): Buffer {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((err, chunk) => {
    if (err) throw err;
    chunks.push(chunk);
  });
  for (const [name, text] of Object.entries(pages)) {
    const file = new ZipDeflate(name);
    zip.add(file);
    file.push(strToU8(text), true);
  }
  zip.end();
  return Buffer.concat(chunks);
}

describe('inflateZipEntriesCapped zip layouts', () => {
  it('reads every entry whose sizes and offset live in a zip64 extra field', async () => {
    const zip = storedZipWithZip64DirectoryFields([
      { name: 'a.md', data: Buffer.from('first page') },
      { name: 'b.md', data: Buffer.from('second page') },
    ]);

    expect(await readTexts(zip)).toEqual([
      ['a.md', 'first page'],
      ['b.md', 'second page'],
    ]);
  });

  it('reads entries written with data descriptors by their directory sizes', async () => {
    const zip = streamedZip({ 'a.md': 'first page', 'b.md': 'second page' });
    const flags = zip.readUInt16LE(6);

    expect(flags & DATA_DESCRIPTOR_FLAG).toBe(DATA_DESCRIPTOR_FLAG);
    expect(zip.readUInt32LE(18)).toBe(0);
    expect(await readTexts(zip)).toEqual([
      ['a.md', 'first page'],
      ['b.md', 'second page'],
    ]);
  });

  it('resolves zip64 directory fields to the real sizes and offsets', async () => {
    const zip = storedZipWithZip64DirectoryFields([
      { name: 'a.md', data: Buffer.from('first page') },
      { name: 'b.md', data: Buffer.from('second page') },
    ]);

    expect(readZipDirectory(zip)).toMatchObject([
      {
        name: 'a.md',
        compressedSize: 10,
        originalSize: 10,
        localHeaderOffset: 0,
      },
      {
        name: 'b.md',
        compressedSize: 11,
        originalSize: 11,
        localHeaderOffset: 30 + 'a.md'.length + 10,
      },
    ]);
  });
});
