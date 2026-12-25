import { vi, type MockInstance } from 'vitest';
import { zipSync, strToU8 } from 'fflate';

import {
  extractAttachmentText,
  DOCX_MIME,
  ZIP_MIME,
  MAX_REQUEST_PARSE_CHARS,
} from './extractAttachmentText';
import type { ChatAttachment } from './buildAttachmentBlocks';
import { wordDocumentWithText } from '../../test/fakes/chatWordDocuments';
import { ConversionProcessPool } from '../../lib/conversionProcessPool';
import { resetConversionPoolForTesting } from '../../lib/conversionPool';

const OWNER = 4242;

function wordThenZip(): ChatAttachment[] {
  return [
    {
      mimeType: DOCX_MIME,
      data: wordDocumentWithText('Docx body text'),
      fileName: 'essay.docx',
    },
    {
      mimeType: ZIP_MIME,
      data: Buffer.from(
        zipSync({ 'page-1.html': strToU8('<p>zip page one</p>') })
      ),
      fileName: 'later.zip',
    },
  ];
}

function zipText(result: { fileName: string; text: string }[]): string {
  return result
    .filter((file) => file.fileName === 'later.zip')
    .map((file) => file.text)
    .join('');
}

describe('extractAttachmentText with a Word attachment before a zip', () => {
  let runTask: MockInstance<ConversionProcessPool['runTask']>;

  beforeEach(() => {
    vi.spyOn(ConversionProcessPool.prototype, 'start').mockImplementation(
      () => undefined
    );
    runTask = vi.spyOn(ConversionProcessPool.prototype, 'runTask');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetConversionPoolForTesting();
  });

  it('still parses the zip when the Word attachment leaves parse budget', async () => {
    runTask.mockResolvedValue('<p>short word body</p>');

    const result = await extractAttachmentText(wordThenZip(), OWNER);

    expect(zipText(result)).toContain('zip page one');
  });

  it('parses less of a zip that follows a Word attachment, within one request parse budget', async () => {
    runTask.mockResolvedValue(`<p>${'w'.repeat(MAX_REQUEST_PARSE_CHARS)}</p>`);

    const result = await extractAttachmentText(wordThenZip(), OWNER);

    expect(result.map((file) => file.fileName)).toContain('essay.docx');
    expect(zipText(result)).not.toContain('zip page one');
  });
});
