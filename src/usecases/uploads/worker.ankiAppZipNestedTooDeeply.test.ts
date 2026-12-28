import { vi } from 'vitest';
import fs from 'node:fs';
import { strToU8, zipSync } from 'fflate';

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

import { runUploadGenerationInWorker } from './worker';
import { pinConversionTaskInput } from '../../lib/conversionTaskInput';
import CardOption from '../../lib/parser/Settings/CardOption';
import Workspace from '../../lib/parser/WorkSpace';
import { MAX_NESTING_LEVELS } from '../../lib/parser/htmlTooLargeToParse';
import type { UploadedFile } from '../../lib/storage/types';

function uploaded(originalname: string, buffer: Buffer): UploadedFile {
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype: 'application/octet-stream',
    size: buffer.length,
    destination: '',
    filename: `stored-${originalname}`,
    path: '',
    key: `key-${originalname}`,
    buffer,
    stream: null as never,
  };
}

const deepField = `${'<b>'.repeat(MAX_NESTING_LEVELS)}x${'</b>'.repeat(MAX_NESTING_LEVELS)}`;
const ankiAppXml = `<deck name="Notes"><cards><card><field name="Front">q</field><field name="Back">${deepField}</field></card></cards></deck>`;

describe('a zip of an AnkiApp export nested too deeply', () => {
  const workspaces: Workspace[] = [];
  const cleanups: (() => Promise<void>)[] = [];

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) await cleanup();
    for (const workspace of workspaces.splice(0)) {
      fs.rmSync(workspace.location, { recursive: true, force: true });
    }
  });

  it('fails under its own name', async () => {
    const workspace = new Workspace(true, 'fs');
    workspaces.push(workspace);
    const pinned = await pinConversionTaskInput({
      paying: false,
      files: [
        uploaded(
          'export.zip',
          Buffer.from(zipSync({ 'deck.xml': strToU8(ankiAppXml) }))
        ),
      ],
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      workspace,
      enqueuedAt: 0,
      userId: null,
    });
    cleanups.push(pinned.cleanup);

    const result = await runUploadGenerationInWorker(pinned.task);

    expect(result.ok ? null : result.error.name).toBe(
      'HtmlNestedTooDeeplyError'
    );
  });
});
