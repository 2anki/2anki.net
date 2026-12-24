import { vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

import {
  DOCX_MIME,
  MAX_REQUEST_PARSE_CHARS,
  ZIP_MIME,
  extractAttachmentText,
} from './extractAttachmentText';
import { ConversionProcessPool } from '../../lib/conversionProcessPool';
import { resetConversionPoolForTesting } from '../../lib/conversionPool';
import { createConversionChildHandler } from '../../lib/conversionChildHandler';
import { convertDocxToHTMLWithoutImages } from '../../infrastracture/adapters/fileConversion/convertDocxToHTML';
import {
  PICTURE_ENTRY,
  TEXT_AFTER_THE_PICTURE,
  wordDocumentWithPicture,
} from '../../test/fakes/wordDocumentWithPicture';
import { recordZipEntryReads } from '../../test/fakes/recordZipEntryReads';

const OWNER = 4242;

const notInChat = () => Promise.reject(new Error('not a chat task'));

const childHandler = createConversionChildHandler({
  runConversion: notInChat,
  runUpload: notInChat,
  runDocxToHtml: (data) => convertDocxToHTMLWithoutImages(data),
});

describe('extractAttachmentText with a Word document holding a picture', () => {
  const coverBytes = MAX_REQUEST_PARSE_CHARS;

  beforeEach(() => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    vi.spyOn(ConversionProcessPool.prototype, 'runTask').mockImplementation(
      (payload) => childHandler(payload, () => {})
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetConversionPoolForTesting();
  });

  it('reads the body after a cover picture whose base64 alone would fill the parse budget', async () => {
    expect(Math.ceil(coverBytes / 3) * 4).toBeGreaterThan(
      MAX_REQUEST_PARSE_CHARS
    );

    const result = await extractAttachmentText(
      [
        {
          mimeType: DOCX_MIME,
          data: wordDocumentWithPicture(coverBytes),
          fileName: 'essay.docx',
        },
      ],
      OWNER
    );

    expect(result).toEqual([
      { fileName: 'essay.docx', text: TEXT_AFTER_THE_PICTURE },
    ]);
  });

  it('never reads the picture entry of a Word document', async () => {
    const read = recordZipEntryReads();

    const result = await extractAttachmentText(
      [
        {
          mimeType: DOCX_MIME,
          data: wordDocumentWithPicture(coverBytes),
          fileName: 'essay.docx',
        },
      ],
      OWNER
    );

    expect(result.map((file) => file.text)).toEqual([TEXT_AFTER_THE_PICTURE]);
    expect(read).toContain('word/document.xml');
    expect(read).not.toContain(PICTURE_ENTRY);
  });

  it('still reads a later attachment after a Word document with a large picture', async () => {
    const result = await extractAttachmentText(
      [
        {
          mimeType: DOCX_MIME,
          data: wordDocumentWithPicture(coverBytes),
          fileName: 'essay.docx',
        },
        {
          mimeType: ZIP_MIME,
          data: Buffer.from(
            zipSync({ 'notes.html': strToU8('<p>notes after the essay</p>') })
          ),
          fileName: 'later.zip',
        },
      ],
      OWNER
    );

    expect(result.map((file) => file.text)).toEqual([
      TEXT_AFTER_THE_PICTURE,
      'notes after the essay',
    ]);
  });
});
