import { strFromU8, unzipSync } from 'fflate';

import { storedCopyWithinDeclaredSizes } from './storedCopyWithinDeclaredSizes';
import { zipDirectoryRecords } from '../../lib/zip/walkZipDirectory';
import {
  storedZipOfSharedRecord,
  zipOfMembers,
} from '../../test/fakes/unusualZips';

const body = Buffer.from(
  `<w:document>${'<w:p><w:r><w:t>words</w:t></w:r></w:p>'.repeat(200)}</w:document>`
);

function namesAndText(zip: Buffer): Record<string, string> {
  const entries = unzipSync(new Uint8Array(zip));
  return Object.fromEntries(
    Object.entries(entries).map(([name, bytes]) => [name, strFromU8(bytes)])
  );
}

describe('storedCopyWithinDeclaredSizes', () => {
  it('copies every entry, stored, with the bytes it inflates to', () => {
    const zip = zipOfMembers([
      { name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
      { name: 'word/document.xml', data: body },
    ]);

    const copy = storedCopyWithinDeclaredSizes(zip);

    expect(copy).not.toBeNull();
    expect(namesAndText(copy as Buffer)).toEqual({
      '[Content_Types].xml': '<Types/>',
      'word/document.xml': body.toString(),
    });
    const records = zipDirectoryRecords(copy as Buffer);
    expect(records).not.toBe('unreadable');
    expect(
      (records as { method: number }[]).map((record) => record.method)
    ).toEqual([0, 0]);
  });

  it('keeps the last of two entries with the same name, as the converter does', () => {
    const zip = zipOfMembers([
      { name: 'word/document.xml', data: Buffer.from('first') },
      { name: 'word/document.xml', data: Buffer.from('second') },
    ]);

    expect(namesAndText(storedCopyWithinDeclaredSizes(zip) as Buffer)).toEqual({
      'word/document.xml': 'second',
    });
  });

  it.each([
    ['declares less than it inflates to', body.length - 1],
    ['declares an inflated size of 0', 0],
  ])('refuses a deflated entry that %s', (_case, declaredOriginalSize) => {
    const zip = zipOfMembers([
      { name: 'word/document.xml', data: body, declaredOriginalSize },
    ]);

    expect(storedCopyWithinDeclaredSizes(zip)).toBeNull();
  });

  it('refuses a deflated entry that inflates to megabytes past a small declared size', () => {
    const zip = zipOfMembers([
      {
        name: 'word/document.xml',
        data: Buffer.alloc(64 * 1024 * 1024),
        declaredOriginalSize: 1024,
      },
    ]);

    expect(storedCopyWithinDeclaredSizes(zip)).toBeNull();
  });

  it('copies a stored entry as its stored bytes', () => {
    const page = Buffer.from('<w:document/>');
    const zip = storedZipOfSharedRecord(page, [
      { name: 'word/document.xml', size: page.length, originalSize: 0 },
    ]);

    expect(namesAndText(storedCopyWithinDeclaredSizes(zip) as Buffer)).toEqual({
      'word/document.xml': '<w:document/>',
    });
  });

  it.each([
    ['an encrypted entry', (zip: Buffer) => setDirectoryEntryField(zip, 8, 1)],
    [
      'an entry compressed by a method other than deflate',
      (zip: Buffer) => setDirectoryEntryField(zip, 10, 12),
    ],
  ])('refuses %s', (_case, alter) => {
    const zip = zipOfMembers([{ name: 'word/document.xml', data: body }]);

    expect(storedCopyWithinDeclaredSizes(alter(zip))).toBeNull();
  });

  it('refuses bytes that are not a zip', () => {
    expect(storedCopyWithinDeclaredSizes(Buffer.from('not a zip'))).toBeNull();
  });
});

function setDirectoryEntryField(
  zip: Buffer,
  fieldOffset: number,
  value: number
): Buffer {
  const altered = Buffer.from(zip);
  const directoryEntry = altered.indexOf(Buffer.from([0x50, 0x4b, 1, 2]));
  altered.writeUInt16LE(value, directoryEntry + fieldOffset);
  return altered;
}
