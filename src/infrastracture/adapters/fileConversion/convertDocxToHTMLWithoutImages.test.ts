import { vi } from 'vitest';
import mammoth from 'mammoth';

import {
  convertDocxToHTML,
  convertDocxToHTMLWithoutImages,
} from './convertDocxToHTML';
import {
  PICTURE_ENTRY,
  TEXT_AFTER_THE_PICTURE,
  wordDocumentWithPicture,
} from '../../../test/fakes/wordDocumentWithPicture';
import { recordZipEntryReads } from '../../../test/fakes/recordZipEntryReads';

const LARGE_PICTURE_BYTES = 8 * 1024 * 1024;

describe('convertDocxToHTMLWithoutImages', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('converts the text of a Word document without reading its large picture', async () => {
    const read = recordZipEntryReads();

    const html = await convertDocxToHTMLWithoutImages(
      wordDocumentWithPicture(LARGE_PICTURE_BYTES)
    );

    expect(html).toContain(TEXT_AFTER_THE_PICTURE);
    expect(html).not.toContain('data:');
    expect(read).toContain('word/document.xml');
    expect(read).not.toContain(PICTURE_ENTRY);
  });

  it('reads the picture of that document when converting it with a media sink', async () => {
    const read = recordZipEntryReads();

    await convertDocxToHTML(wordDocumentWithPicture(LARGE_PICTURE_BYTES), {
      write: () => 'cover.png',
    });

    expect(read).toContain(PICTURE_ENTRY);
  });

  it('answers each picture with an empty source without calling any of its read methods', async () => {
    const imgElement = vi.spyOn(mammoth.images, 'imgElement');

    await convertDocxToHTMLWithoutImages(wordDocumentWithPicture(16));

    expect(imgElement).toHaveBeenCalledTimes(1);
    const convertPicture = imgElement.mock.calls[0][0];
    const picture = {
      contentType: 'image/png',
      read: vi.fn(),
      readAsArrayBuffer: vi.fn(),
      readAsBase64String: vi.fn(),
      readAsBuffer: vi.fn(),
    };
    await expect(convertPicture(picture)).resolves.toEqual({ src: '' });
    expect(picture.read).not.toHaveBeenCalled();
    expect(picture.readAsArrayBuffer).not.toHaveBeenCalled();
    expect(picture.readAsBase64String).not.toHaveBeenCalled();
    expect(picture.readAsBuffer).not.toHaveBeenCalled();
  });

  it('rejects a file that is not a Word document as docx_parse_failed', async () => {
    await expect(
      convertDocxToHTMLWithoutImages(Buffer.from('%PDF-1.4 not a docx'))
    ).rejects.toThrow(/^docx_parse_failed: /);
  });
});
