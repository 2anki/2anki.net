import { vi, type Mocked } from 'vitest';
vi.mock('../../services/events/eventsSinkInstance', () => {
  const recorded: unknown[] = [];
  return {
    getEventsSink: () => ({
      record: vi.fn((row: unknown) => recorded.push(row)),
    }),
    __recorded: recorded,
  };
});

import ImportApkgToNotionUseCase from './ImportApkgToNotionUseCase';
import {
  InvalidApkgError,
  UNREADABLE_APKG_MESSAGE,
} from '../../services/ApkgPreviewService/extractApkg';
import ApkgPreviewService from '../../services/ApkgPreviewService/ApkgPreviewService';
import ApkgToNotionBlocksService from '../../services/ApkgToNotionBlocksService';
import NotionAPIWrapper from '../../services/NotionService/NotionAPIWrapper';
import JobRepository from '../../data_layer/JobRepository';
import { NormalizedCollection } from '../../services/ApkgPreviewService/types';
import { ParsedApkg } from '../../services/ApkgPreviewService/ApkgPreviewService';
import { APIErrorCode, APIResponseError } from '@notionhq/client';
import * as eventsSinkInstance from '../../services/events/eventsSinkInstance';

function makeCollection(noteCount: number): NormalizedCollection {
  const noteTypes = new Map([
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
  ]);

  const notes = new Map(
    Array.from({ length: noteCount }, (_, i) => [
      i + 1,
      {
        id: i + 1,
        mid: 1,
        tags: '',
        fields: [`Front ${i + 1}`, `Back ${i + 1}`],
      },
    ])
  );

  return {
    noteTypes,
    notes,
    decks: new Map([[1, { id: 1, name: 'Test Deck' }]]),
    cards: Array.from({ length: noteCount }, (_, i) => ({
      id: i + 1,
      nid: i + 1,
      did: 1,
      ord: 0,
    })),
  };
}

function makeParsed(noteCount: number): ParsedApkg {
  return {
    collection: makeCollection(noteCount),
    mediaMap: new Map(),
    mediaEntries: new Map(),
    parsedAt: Date.now(),
  };
}

describe('ImportApkgToNotionUseCase', () => {
  let previewService: Mocked<ApkgPreviewService>;
  let blocksService: ApkgToNotionBlocksService;
  let jobRepository: Mocked<JobRepository>;
  let notionApi: Mocked<NotionAPIWrapper>;
  let useCase: ImportApkgToNotionUseCase;

  beforeEach(() => {
    previewService = {
      parse: vi.fn(),
      getMeta: vi.fn(),
      getCardsPage: vi.fn(),
      getMediaEntry: vi.fn(),
    } as unknown as Mocked<ApkgPreviewService>;

    blocksService = new ApkgToNotionBlocksService();

    jobRepository = {
      updateJobStatus: vi.fn().mockResolvedValue({}),
      create: vi.fn().mockResolvedValue(undefined),
      findJobById: vi.fn(),
    } as unknown as Mocked<JobRepository>;

    notionApi = {
      createPage: vi.fn().mockResolvedValue({ id: 'page-123' }),
      appendBlocks: vi.fn().mockResolvedValue({}),
      getPage: vi.fn().mockResolvedValue({ url: 'https://notion.so/page-123' }),
      uploadFile: vi.fn().mockResolvedValue('file-upload-123'),
    } as unknown as Mocked<NotionAPIWrapper>;

    useCase = new ImportApkgToNotionUseCase(
      previewService,
      blocksService,
      jobRepository,
      () => Promise.resolve()
    );
  });

  it('creates Notion pages and reports completion', async () => {
    previewService.parse.mockResolvedValue(makeParsed(3));

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    expect(notionApi.createPage).toHaveBeenCalledWith(
      'parent-page',
      'Test Deck'
    );
    expect(notionApi.appendBlocks).toHaveBeenCalled();

    const finalUpdate =
      jobRepository.updateJobStatus.mock.calls[
        jobRepository.updateJobStatus.mock.calls.length - 1
      ];
    expect(finalUpdate[2]).toBe('done');
    const result = JSON.parse(finalUpdate[3] as string);
    expect(result.imported).toBe(3);
    expect(result.total_notes).toBe(3);
    expect(result.notion_page_url).toBe('https://notion.so/page-123');
  });

  it('throttles Notion writes by 350ms (THROTTLE_MS) between page creations', async () => {
    previewService.parse.mockResolvedValue(makeParsed(3));
    const delay = vi.fn().mockResolvedValue(undefined);
    const throttledUseCase = new ImportApkgToNotionUseCase(
      previewService,
      blocksService,
      jobRepository,
      delay
    );

    await throttledUseCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    expect(notionApi.createPage).toHaveBeenCalledTimes(1);
    expect(delay).toHaveBeenCalledWith(350);
  });

  it('imports up to the cap and prepends a truncation notice for free users', async () => {
    previewService.parse.mockResolvedValue(makeParsed(5));

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { isPaying: false, maxNotes: 2 }
    );

    const firstBatch = notionApi.appendBlocks.mock
      .calls[0][1] as unknown as Array<{
      type: string;
      paragraph?: { rich_text: Array<{ plain_text: string }> };
    }>;
    expect(firstBatch[0].type).toBe('paragraph');
    expect(firstBatch[0].paragraph!.rich_text[0].plain_text).toBe(
      'Imported the first 2 of 5 notes.'
    );
    const upsell = firstBatch[1].paragraph!.rich_text[0].plain_text;
    expect(upsell).toContain('Upgrade at 2anki.net/pricing');
    expect(firstBatch[2].type).toBe('divider');

    const noteToggles = firstBatch.filter((b) => b.type === 'heading_3');
    expect(noteToggles).toHaveLength(2);

    const finalUpdate =
      jobRepository.updateJobStatus.mock.calls[
        jobRepository.updateJobStatus.mock.calls.length - 1
      ];
    expect(finalUpdate[2]).toBe('done');
    const result = JSON.parse(finalUpdate[3] as string);
    expect(result.imported).toBe(2);
    expect(result.total_notes).toBe(5);
    expect(result.truncated).toBe(true);
    expect(result.note_cap).toBe(2);
  });

  it('writes no truncation notice for paying users without an upgrade pitch', async () => {
    previewService.parse.mockResolvedValue(makeParsed(4));

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { isPaying: true, maxNotes: 3 }
    );

    const firstBatch = notionApi.appendBlocks.mock
      .calls[0][1] as unknown as Array<{
      type: string;
      paragraph?: { rich_text: Array<{ plain_text: string }> };
    }>;
    const noticeText = firstBatch[0]
      .paragraph!.rich_text.map((s) => s.plain_text)
      .join('');
    expect(noticeText).toBe(
      'Imported the first 3 of 4 notes. The remaining 1 notes were not imported — your plan imports up to 3 notes at a time.'
    );
    expect(noticeText).not.toContain('pricing');
    const contactText = firstBatch[1].paragraph!.rich_text[0].plain_text;
    expect(contactText).toBe(
      'Need a higher limit? Email support@2anki.net and we will raise it for you.'
    );
    expect(firstBatch[2].type).toBe('divider');
  });

  it('adds no notice when the deck is under the cap', async () => {
    previewService.parse.mockResolvedValue(makeParsed(2));

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const firstBatch = notionApi.appendBlocks.mock
      .calls[0][1] as unknown as Array<{ type: string }>;
    expect(firstBatch.every((b) => b.type === 'heading_3')).toBe(true);

    const finalUpdate =
      jobRepository.updateJobStatus.mock.calls[
        jobRepository.updateJobStatus.mock.calls.length - 1
      ];
    const result = JSON.parse(finalUpdate[3] as string);
    expect(result.truncated).toBe(false);
  });

  it('tracks progress during batch writes', async () => {
    previewService.parse.mockResolvedValue(makeParsed(3));

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const progressCalls = jobRepository.updateJobStatus.mock.calls.filter(
      (c) => c[2] === 'processing'
    );
    expect(progressCalls.length).toBeGreaterThanOrEqual(1);
    expect(progressCalls[0][3]).toMatch(/0\/3/);
  });

  it('marks the job as failed on Notion API errors', async () => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(new Error('Notion rate limit'));

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall).toBeDefined();
    expect(failCall![3]).toBe(
      'Import failed. Please try again or contact support.'
    );
  });

  it('logs when the job cannot be marked failed, instead of leaving it silently processing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(new Error('Notion rate limit'));
    const statusFailure = new Error('connection terminated');
    jobRepository.updateJobStatus.mockImplementation((_id, _owner, status) =>
      status === 'failed'
        ? Promise.reject(statusFailure)
        : Promise.resolve(undefined)
    );

    await expect(
      useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        'user-1',
        notionApi,
        'job-1',
        { maxNotes: 10000 }
      )
    ).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledWith(
      '[apkg-import] job=none request=none could not be marked failed',
      {
        error: expect.objectContaining({
          name: 'Error',
          message: 'connection terminated',
        }),
      }
    );
    error.mockRestore();
  });

  function makeNotionError(code: string, status: number): APIResponseError {
    return new APIResponseError({
      code: code as APIErrorCode,
      message: `Notion error: ${code}`,
      status,
      headers: {},
      rawBodyText: '',
      additional_data: undefined,
      request_id: undefined,
    });
  }

  it('surfaces a reconnect message on Notion 401 unauthorized', async () => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(
      makeNotionError(APIErrorCode.Unauthorized, 401)
    );

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(
      'Notion sign-in expired. Reconnect Notion and try again.'
    );
  });

  it('surfaces a permissions message on Notion 403 restricted resource', async () => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(
      makeNotionError(APIErrorCode.RestrictedResource, 403)
    );

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(
      "2anki can't write to this Notion page. Share it with the 2anki integration."
    );
  });

  it('surfaces a page-deleted message on Notion 404 object not found', async () => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(
      makeNotionError(APIErrorCode.ObjectNotFound, 404)
    );

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(
      'The Notion page is gone. Pick a different destination page.'
    );
  });

  it('surfaces a rate-limit message on Notion 429', async () => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(
      makeNotionError(APIErrorCode.RateLimited, 429)
    );

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(
      'Notion is rate-limiting this account. Try again in a minute.'
    );
  });

  it('surfaces a trashed-page message on a Notion archived-ancestor 400', async () => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(
      new APIResponseError({
        code: APIErrorCode.ValidationError,
        message:
          "Can't edit page on block with an archived ancestor. You must unarchive the ancestor before editing page.",
        status: 400,
        headers: {},
        rawBodyText: '',
        additional_data: undefined,
        request_id: undefined,
      })
    );

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(
      'The Notion page you picked is in the trash. Restore it in Notion or pick a different destination page.'
    );
  });

  it('surfaces the trashed-page message when Notion refuses to edit an archived block', async () => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(
      new APIResponseError({
        code: APIErrorCode.ValidationError,
        message:
          "Can't edit block that is archived. You must unarchive the block before editing.",
        status: 400,
        headers: {},
        rawBodyText: '',
        additional_data: undefined,
        request_id: undefined,
      })
    );

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(
      'The Notion page you picked is in the trash. Restore it in Notion or pick a different destination page.'
    );
  });

  it('keeps the generic message for other Notion 400 validation errors', async () => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(
      makeNotionError(APIErrorCode.ValidationError, 400)
    );

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(
      'Import failed. Please try again or contact support.'
    );
  });

  it.each([
    [APIErrorCode.InternalServerError, 500],
    [APIErrorCode.ServiceUnavailable, 503],
    [APIErrorCode.GatewayTimeout, 504],
  ])('surfaces a Notion outage message on 5xx (%s)', async (code, status) => {
    previewService.parse.mockResolvedValue(makeParsed(1));
    notionApi.createPage.mockRejectedValue(makeNotionError(code, status));

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(
      'Notion is having issues. Try again in a few minutes.'
    );
  });

  it('surfaces a parse-error message when previewService.parse throws a sqlite error', async () => {
    const sqliteError = Object.assign(new Error('file is not a database'), {
      code: 'SQLITE_NOTADB',
    });
    previewService.parse.mockRejectedValue(sqliteError);

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(UNREADABLE_APKG_MESSAGE);
  });

  it('surfaces a parse-error message when the deck file is damaged', async () => {
    previewService.parse.mockRejectedValue(
      new InvalidApkgError('the note types are not JSON')
    );

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(UNREADABLE_APKG_MESSAGE);
  });

  it('surfaces a parse-error message when previewService.parse throws a generic parse error', async () => {
    const parseError = Object.assign(
      new Error('No Anki collection found in zip'),
      { code: 'SQLITE_CANTOPEN' }
    );
    previewService.parse.mockRejectedValue(parseError);

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    const failCall = jobRepository.updateJobStatus.mock.calls.find(
      (c) => c[2] === 'failed'
    );
    expect(failCall![3]).toBe(UNREADABLE_APKG_MESSAGE);
  });

  it('handles sub-decks by creating nested pages', async () => {
    const collection = makeCollection(1);
    collection.decks.set(2, { id: 2, name: 'Parent::Child' });
    collection.notes.set(2, {
      id: 2,
      mid: 1,
      tags: '',
      fields: ['Front 2', 'Back 2'],
    });
    collection.cards.push({ id: 2, nid: 2, did: 2, ord: 0 });
    const parsed: ParsedApkg = {
      collection,
      mediaMap: new Map(),
      mediaEntries: new Map(),
      parsedAt: Date.now(),
    };

    previewService.parse.mockResolvedValue(parsed);

    await useCase.execute(
      Buffer.from('fake'),
      'parent-page',
      'user-1',
      notionApi,
      'job-1',
      { maxNotes: 10000 }
    );

    expect(notionApi.createPage).toHaveBeenCalledTimes(3);
    const pageNames = notionApi.createPage.mock.calls.map((c) => c[1]);
    expect(pageNames).toContain('Parent');
    expect(pageNames).toContain('Child');
  });

  describe('note progress', () => {
    function progressMessages(): string[] {
      return jobRepository.updateJobStatus.mock.calls
        .filter((c) => c[2] === 'processing' && /notes$/.test(String(c[3])))
        .map((c) => String(c[3]));
    }

    function imageNoteParsed(noteCount: number): ParsedApkg {
      const collection = makeCollection(noteCount);
      for (const note of collection.notes.values()) {
        note.fields = ['<img src="map.png">', 'Nile'];
      }
      return {
        collection,
        mediaMap: new Map([['map.png', '0']]),
        mediaEntries: new Map([['0', Buffer.from('png')]]),
        parsedAt: Date.now(),
      };
    }

    it('counts one image note as one note, not its three blocks', async () => {
      previewService.parse.mockResolvedValue(imageNoteParsed(1));

      await useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        'user-1',
        notionApi,
        'job-1',
        { maxNotes: 10000 }
      );

      expect(notionApi.appendBlocks.mock.calls[0][1]).toHaveLength(3);
      expect(progressMessages()).toEqual(['0/1 notes', '1/1 notes']);
    });

    it('counts only the notes a batch finishes when one is split across batches', async () => {
      previewService.parse.mockResolvedValue(imageNoteParsed(20));

      await useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        'user-1',
        notionApi,
        'job-1',
        { maxNotes: 10000 }
      );

      expect(notionApi.appendBlocks).toHaveBeenCalledTimes(2);
      expect(progressMessages()).toEqual([
        '0/20 notes',
        '16/20 notes',
        '20/20 notes',
      ]);
    });

    it('does not count the truncation notice as notes', async () => {
      previewService.parse.mockResolvedValue(makeParsed(5));

      await useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        'user-1',
        notionApi,
        'job-1',
        { isPaying: false, maxNotes: 2 }
      );

      expect(progressMessages()).toEqual(['0/2 notes', '2/2 notes']);
    });

    it('carries the count across nested decks', async () => {
      const collection = makeCollection(1);
      collection.decks.set(2, { id: 2, name: 'Parent::Child' });
      collection.notes.set(2, {
        id: 2,
        mid: 1,
        tags: '',
        fields: ['Front 2', 'Back 2'],
      });
      collection.cards.push({ id: 2, nid: 2, did: 2, ord: 0 });
      previewService.parse.mockResolvedValue({
        collection,
        mediaMap: new Map(),
        mediaEntries: new Map(),
        parsedAt: Date.now(),
      });

      await useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        'user-1',
        notionApi,
        'job-1',
        { maxNotes: 10000 }
      );

      expect(progressMessages()).toEqual([
        '0/2 notes',
        '1/2 notes',
        '2/2 notes',
      ]);
    });
  });

  describe('usage event', () => {
    function recordedEvents(): Array<Record<string, unknown>> {
      return (
        eventsSinkInstance as unknown as {
          __recorded: Array<Record<string, unknown>>;
        }
      ).__recorded;
    }

    beforeEach(() => {
      recordedEvents().length = 0;
    });

    it('records apkg_imported with the note count when the import finishes', async () => {
      previewService.parse.mockResolvedValue(makeParsed(3));

      await useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        '42',
        notionApi,
        'job-1',
        { maxNotes: 10000 }
      );

      expect(recordedEvents()).toEqual([
        expect.objectContaining({
          name: 'apkg_imported',
          user_id: 42,
          anonymous_id: null,
          props: { note_count: 3, truncated: false },
        }),
      ]);
    });

    it('marks a truncated import in the event props', async () => {
      previewService.parse.mockResolvedValue(makeParsed(5));

      await useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        '42',
        notionApi,
        'job-1',
        { isPaying: false, maxNotes: 2 }
      );

      expect(recordedEvents()).toEqual([
        expect.objectContaining({
          props: { note_count: 2, truncated: true },
        }),
      ]);
    });

    it('records a non-numeric owner as no user so it cannot poison the event batch', async () => {
      previewService.parse.mockResolvedValue(makeParsed(1));

      await useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        'user-1',
        notionApi,
        'job-1',
        { maxNotes: 10000 }
      );

      expect(recordedEvents()).toEqual([
        expect.objectContaining({ user_id: null }),
      ]);
    });

    it('records nothing when the import fails', async () => {
      previewService.parse.mockRejectedValue(new Error('corrupt collection'));

      await useCase.execute(
        Buffer.from('fake'),
        'parent-page',
        '42',
        notionApi,
        'job-1',
        { maxNotes: 10000 }
      );

      expect(recordedEvents()).toEqual([]);
    });
  });

  it('parses each import under its own key, even two started in the same millisecond', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-17T12:00:00Z'));
    try {
      previewService.parse.mockResolvedValue(makeParsed(1));
      const imports = ['job-1', 'job-2'].map((jobId) =>
        useCase.execute(
          Buffer.from(jobId),
          'parent-page',
          'user-1',
          notionApi,
          jobId,
          { maxNotes: 10000 }
        )
      );
      await vi.runAllTimersAsync();
      await Promise.all(imports);
    } finally {
      vi.useRealTimers();
    }

    const keys = previewService.parse.mock.calls.map(([key]) => key);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(2);
  });
});
