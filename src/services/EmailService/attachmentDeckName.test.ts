import { attachmentDeckName, cleanDeckName } from './cleanDeckName';

describe('attachmentDeckName with a scheme address in the title', () => {
  const title = 'Physics https://example.com/notes';

  it('keeps the address, since an attachment name is not turned into a link', () => {
    expect(attachmentDeckName(title)).toBe(title);
  });

  it('differs from the message text, which drops the whole name', () => {
    expect(cleanDeckName(title)).toBeNull();
  });
});
