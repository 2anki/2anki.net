import { vi, type MockedFunction } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as childProcess from 'child_process';

vi.mock('child_process', async () => ({
  ...(await vi.importActual<typeof import('child_process')>('child_process')),
  spawn: vi.fn(),
}));

vi.mock('../../../services/events/track', () => ({
  track: vi.fn(),
}));

import { PrepareDeck } from './PrepareDeck';
import { NotAPowerPointFileError } from './ConvertPPTToPDF';
import CardOption from '../../../lib/parser/Settings/CardOption';
import type Workspace from '../../../lib/parser/WorkSpace';
import {
  jobFailureReasonCode,
  jobFailureReasonFromError,
} from '../../../usecases/jobs/jobFailureReason';
import { isExpectedUploadState } from '../../../lib/upload/isExpectedUploadState';

const mockedSpawn = childProcess.spawn as MockedFunction<
  typeof childProcess.spawn
>;

describe('PrepareDeck, an HTML file uploaded under a .pptx name', () => {
  let location: string;

  beforeEach(() => {
    vi.clearAllMocks();
    location = fs.mkdtempSync(path.join(os.tmpdir(), 'not-a-powerpoint-'));
  });

  afterEach(() => {
    fs.rmSync(location, { recursive: true, force: true });
  });

  async function convertRenamedHtml(): Promise<unknown> {
    return PrepareDeck({
      name: 'slides.pptx',
      files: [
        {
          name: 'slides.pptx',
          contents: Buffer.from(
            '<!doctype html><html><body><img src="http://127.0.0.1/x.png"></body></html>'
          ),
        },
      ],
      settings: new CardOption({
        ...CardOption.LoadDefaultOptions(),
        'process-pdfs': 'true',
      }),
      noLimits: false,
      workspace: { location } as Workspace,
    }).then(
      () => null,
      (error: unknown) => error
    );
  }

  it('fails the job with the not-a-PowerPoint code and message, without starting LibreOffice', async () => {
    const error = await convertRenamedHtml();

    expect(error).toBeInstanceOf(NotAPowerPointFileError);
    expect(jobFailureReasonCode(error)).toBe('not_a_powerpoint');
    expect(jobFailureReasonFromError(error, 'job-1')).toBe(
      new NotAPowerPointFileError().message
    );
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  it('is treated as the user input state on the sync upload path', async () => {
    const error = await convertRenamedHtml();

    expect(isExpectedUploadState(error)).toBe(true);
  });
});
