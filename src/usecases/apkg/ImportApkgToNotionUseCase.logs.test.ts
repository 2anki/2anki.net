import { inspect } from 'node:util';
import { vi, type Mocked } from 'vitest';
import { APIErrorCode, APIResponseError } from '@notionhq/client';

vi.mock('../../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({ record: vi.fn() }),
}));

import ImportApkgToNotionUseCase from './ImportApkgToNotionUseCase';
import ApkgPreviewService, {
  ParsedApkg,
} from '../../services/ApkgPreviewService/ApkgPreviewService';
import ApkgToNotionBlocksService from '../../services/ApkgToNotionBlocksService';
import NotionAPIWrapper from '../../services/NotionService/NotionAPIWrapper';
import JobRepository from '../../data_layer/JobRepository';

const JOB_OBJECT_ID = '3f2b8c1e-9d4a-4e7b-a1c2-5d6e7f8a9b0c';
const NOTION_PAGE_ID = '1a2b3c4d5e6f47a8b9c0d1e2f3a4b5c6';
const JOB_ROW_ID = 77;
const REQUEST_ID = 'req-4f1a';

function parsedDeck(withImage = false): ParsedApkg {
  return {
    collection: {
      noteTypes: new Map([
        [
          1,
          {
            id: 1,
            name: 'Basic',
            type: 0 as const,
            css: '',
            fields: [
              { name: 'Front', ord: 0 },
              { name: 'Back', ord: 1 },
            ],
            templates: [{ name: 'Card 1', ord: 0, qfmt: '', afmt: '' }],
          },
        ],
      ]),
      notes: new Map([[1, { id: 1, mid: 1, tags: '', fields: ['F', 'B'] }]]),
      decks: new Map([[1, { id: 1, name: 'Deck' }]]),
      cards: [{ id: 1, nid: 1, did: 1, ord: 0 }],
    },
    mediaMap: withImage ? new Map([['photo.png', '0']]) : new Map(),
    mediaEntries: withImage
      ? new Map([['0', Buffer.from('png')]])
      : new Map<string, Buffer>(),
    parsedAt: Date.now(),
  };
}

function notionErrorNamingThePage(): APIResponseError {
  return new APIResponseError({
    code: APIErrorCode.ObjectNotFound,
    message: `Could not find page with ID: ${NOTION_PAGE_ID}. Make sure the relevant pages and databases are shared with your integration.`,
    status: 404,
    headers: {},
    rawBodyText: '',
    additional_data: undefined,
    request_id: undefined,
  });
}

function everyErrorLine(): string {
  return vi
    .mocked(console.error)
    .mock.calls.map((args) =>
      args.map((arg) => inspect(arg, { depth: 10 })).join(' ')
    )
    .join('\n');
}

describe('ImportApkgToNotionUseCase log lines', () => {
  let previewService: Mocked<ApkgPreviewService>;
  let jobRepository: Mocked<JobRepository>;
  let notionApi: Mocked<NotionAPIWrapper>;
  let useCase: ImportApkgToNotionUseCase;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    previewService = {
      parse: vi.fn().mockResolvedValue(parsedDeck()),
    } as unknown as Mocked<ApkgPreviewService>;
    jobRepository = {
      updateJobStatus: vi.fn().mockResolvedValue({}),
    } as unknown as Mocked<JobRepository>;
    notionApi = {
      createPage: vi.fn().mockResolvedValue({ id: 'page-123' }),
      appendBlocks: vi.fn().mockResolvedValue({}),
      getPage: vi.fn().mockResolvedValue({ url: 'https://notion.so/p' }),
      uploadFile: vi.fn().mockResolvedValue('file-upload-123'),
    } as unknown as Mocked<NotionAPIWrapper>;
    useCase = new ImportApkgToNotionUseCase(
      previewService,
      new ApkgToNotionBlocksService(),
      jobRepository,
      () => Promise.resolve()
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function runImport(
    options: { jobRowId?: number | null; requestId?: string } = {}
  ) {
    return useCase.execute(
      Buffer.from('apkg'),
      'parent-page',
      '1',
      notionApi,
      JOB_OBJECT_ID,
      {
        maxNotes: 100,
        jobRowId: JOB_ROW_ID,
        requestId: REQUEST_ID,
        ...options,
      }
    );
  }

  it('logs a failed import by its job number and request, with the Notion error class and code but not the page id', async () => {
    notionApi.createPage.mockRejectedValue(notionErrorNamingThePage());

    await runImport();

    expect(console.error).toHaveBeenCalledWith(
      `[apkg-import] job=${JOB_ROW_ID} request=${REQUEST_ID} failed`,
      {
        error: expect.objectContaining({
          name: 'APIResponseError',
          code: APIErrorCode.ObjectNotFound,
          message: expect.stringContaining('Could not find page with ID'),
        }),
      }
    );
    expect(everyErrorLine()).not.toContain(NOTION_PAGE_ID);
    expect(everyErrorLine()).not.toContain(JOB_OBJECT_ID);
  });

  it('logs a failed image upload by its job number, without the page id', async () => {
    previewService.parse.mockResolvedValue(parsedDeck(true));
    notionApi.uploadFile.mockRejectedValue(notionErrorNamingThePage());

    await runImport();

    expect(console.error).toHaveBeenCalledWith(
      `[apkg-import] job=${JOB_ROW_ID} request=${REQUEST_ID} failed to upload an image`,
      {
        error: expect.objectContaining({
          name: 'APIResponseError',
          code: APIErrorCode.ObjectNotFound,
        }),
      }
    );
    expect(everyErrorLine()).not.toContain(NOTION_PAGE_ID);
    expect(everyErrorLine()).not.toContain(JOB_OBJECT_ID);
  });

  it('logs a failed media step by its job number, without the job object id', async () => {
    previewService.parse.mockResolvedValue(parsedDeck(true));
    jobRepository.updateJobStatus.mockImplementation(
      (_id, _owner, _status, reason) =>
        reason === 'uploading images'
          ? Promise.reject(new Error(`no job row for object ${JOB_OBJECT_ID}`))
          : Promise.resolve(undefined)
    );

    await runImport();

    expect(console.error).toHaveBeenCalledWith(
      `[apkg-import] job=${JOB_ROW_ID} request=${REQUEST_ID} media upload failed, continuing without images`,
      { error: expect.objectContaining({ name: 'Error' }) }
    );
    expect(everyErrorLine()).not.toContain(JOB_OBJECT_ID);
  });

  it('logs a job that cannot be marked failed by its job number, keeping the error code', async () => {
    notionApi.createPage.mockRejectedValue(notionErrorNamingThePage());
    const statusFailure = Object.assign(
      new Error(`update failed for ${JOB_OBJECT_ID}`),
      { code: '23505' }
    );
    jobRepository.updateJobStatus.mockImplementation((_id, _owner, status) =>
      status === 'failed'
        ? Promise.reject(statusFailure)
        : Promise.resolve(undefined)
    );

    await runImport();

    expect(console.error).toHaveBeenCalledWith(
      `[apkg-import] job=${JOB_ROW_ID} request=${REQUEST_ID} could not be marked failed`,
      { error: expect.objectContaining({ name: 'Error', code: '23505' }) }
    );
    expect(everyErrorLine()).not.toContain(JOB_OBJECT_ID);
  });

  it('names the retried failure write by its job number', async () => {
    notionApi.createPage.mockRejectedValue(notionErrorNamingThePage());
    let blipped = false;
    jobRepository.updateJobStatus.mockImplementation((_id, _owner, status) => {
      if (status === 'failed' && !blipped) {
        blipped = true;
        return Promise.reject(
          Object.assign(new Error('connect ECONNREFUSED'), {
            code: 'ECONNREFUSED',
          })
        );
      }
      return Promise.resolve(undefined);
    });

    await runImport();

    const warnings = vi
      .mocked(console.warn)
      .mock.calls.map(([line]) => String(line));
    expect(warnings).toEqual([
      expect.stringMatching(
        new RegExp(
          `^\\[apkg-import\\] job=${JOB_ROW_ID} request=${REQUEST_ID} failure write hit a connection error`
        )
      ),
    ]);
    expect(warnings.join('\n')).not.toContain(JOB_OBJECT_ID);
  });

  it('logs none for an import with no job number or request', async () => {
    notionApi.createPage.mockRejectedValue(notionErrorNamingThePage());

    await runImport({ jobRowId: null, requestId: undefined });

    expect(console.error).toHaveBeenCalledWith(
      '[apkg-import] job=none request=none failed',
      expect.anything()
    );
    expect(everyErrorLine()).not.toContain(JOB_OBJECT_ID);
  });
});
