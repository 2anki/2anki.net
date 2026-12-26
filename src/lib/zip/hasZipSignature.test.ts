import { hasZipSignature } from './hasZipSignature';
import { buildTinyApkg } from '../../test/fixtures/apkg/buildTinyApkg';

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('hasZipSignature', () => {
  it.each([
    ['a real deck', buildTinyApkg()],
    ['an empty archive', Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0])],
    [
      'a zip led by the spanning marker',
      Buffer.from([0x50, 0x4b, 0x07, 0x08, 0x50, 0x4b, 0x03, 0x04]),
    ],
  ])('accepts %s', (_label, bytes) => {
    expect(hasZipSignature(bytes)).toBe(true);
  });

  it.each([
    ['an HTML page', Buffer.from('<!doctype html><html></html>')],
    ['a PNG', PNG_HEAD],
    ['nothing', Buffer.alloc(0)],
    ['the first two bytes of a zip only', Buffer.from([0x50, 0x4b])],
    ['a PNG with a zip appended', Buffer.concat([PNG_HEAD, buildTinyApkg()])],
  ])('refuses %s', (_label, bytes) => {
    expect(hasZipSignature(bytes)).toBe(false);
  });

  it('reads the signature off a subarray, not the start of its buffer', () => {
    const bytes = Buffer.concat([PNG_HEAD, buildTinyApkg()]);

    expect(hasZipSignature(bytes.subarray(PNG_HEAD.length))).toBe(true);
  });
});
