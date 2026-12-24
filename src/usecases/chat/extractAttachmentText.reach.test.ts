import { vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

import {
  extractAttachmentText,
  MAX_ZIP_TEXT_ENTRY_BYTES,
  ZIP_MIME,
} from './extractAttachmentText';
import type { ChatAttachment } from './buildAttachmentBlocks';
import { zipOfMembers } from '../../test/fakes/unusualZips';

const OWNER = 4242;

function zipAttachment(data: Buffer): ChatAttachment {
  return { mimeType: ZIP_MIME, data, fileName: 'export.zip' };
}

describe('extractAttachmentText zip entries the hardening changed', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads every entry that repeats a name, in directory order', async () => {
    const zip = zipOfMembers([
      { name: 'page.md', data: Buffer.from('first copy') },
      { name: 'page.md', data: Buffer.from('second copy') },
    ]);

    const result = await extractAttachmentText([zipAttachment(zip)], OWNER);

    expect(result).toEqual([
      { fileName: 'export.zip', text: 'first copy\n\nsecond copy' },
    ]);
  });

  it('drops an honestly sized Markdown entry one byte over the entry cap and keeps the small one', async () => {
    const zip = Buffer.from(
      zipSync({
        'notes.md': strToU8('small notes'),
        'large.md': strToU8('x'.repeat(MAX_ZIP_TEXT_ENTRY_BYTES + 1)),
      })
    );

    const result = await extractAttachmentText([zipAttachment(zip)], OWNER);

    expect(result).toEqual([{ fileName: 'export.zip', text: 'small notes' }]);
  });
});
