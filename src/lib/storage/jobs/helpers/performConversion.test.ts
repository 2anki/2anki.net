import { vi, type Mock, type MockInstance } from 'vitest';

const sendgridSend = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);
vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send: sendgridSend };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('../../StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      getWorkspacePath: () => '/tmp/fake-workspace',
      getFileContents: vi.fn().mockResolvedValue(null),
    };
  }),
}));

vi.mock('../../../../usecases/jobs/CreateJobWorkSpaceUseCase');
vi.mock('../../../../usecases/jobs/CreateFlashcardsForJobUseCase');
vi.mock('../../../../usecases/jobs/SetJobFailedUseCase');
vi.mock('../../../../usecases/jobs/BuildDeckForJobUseCase');
vi.mock('../../../../usecases/jobs/CompleteJobUseCase');
vi.mock('../../../../usecases/jobs/NotifyUserUseCase');
vi.mock('../../../../data_layer/JobRepository');
vi.mock('../../../../data_layer/UsersRepository');
vi.mock('../../../../data_layer/NotionRespository');
vi.mock('../../../../usecases/users/CheckMonthlyCardLimitUseCase', async () => {
  const actual = await vi.importActual<
    typeof import('../../../../usecases/users/CheckMonthlyCardLimitUseCase')
  >('../../../../usecases/users/CheckMonthlyCardLimitUseCase');
  return {
    ...actual,
    CheckMonthlyCardLimitUseCase: vi.fn(),
  };
});
vi.mock('../../../../services/events/track', () => ({ track: vi.fn() }));

const mockRecordUnsupported = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined)
);
vi.mock('../../../../data_layer/UnsupportedNotionBlockRepository', () => ({
  UnsupportedNotionBlockRepository: vi.fn().mockImplementation(function () {
    return { record: mockRecordUnsupported };
  }),
}));

const mockRecordOutputStats = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined)
);
vi.mock('../../../../data_layer/ConversionOutputStatsRepository', () => ({
  ConversionOutputStatsRepository: vi.fn().mockImplementation(function () {
    return { record: mockRecordOutputStats };
  }),
}));

const mockRecordDeckScore = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined)
);
vi.mock('../../../../data_layer/ConversionRuleScoresRepository', () => ({
  ConversionRuleScoresRepository: vi.fn().mockImplementation(function () {
    return { record: mockRecordDeckScore };
  }),
}));

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import { APIResponseError, APIErrorCode } from '@notionhq/client';
import performConversion from './performConversion';
import NotionAPIWrapper from '../../../../services/NotionService/NotionAPIWrapper';
import NotionRepository from '../../../../data_layer/NotionRespository';
import { CreateJobWorkSpaceUseCase } from '../../../../usecases/jobs/CreateJobWorkSpaceUseCase';
import { SetJobFailedUseCase } from '../../../../usecases/jobs/SetJobFailedUseCase';
import { CreateFlashcardsForJobUseCase } from '../../../../usecases/jobs/CreateFlashcardsForJobUseCase';
import {
  NOTION_TOKEN_EXPIRED_REASON,
  EMPTY_DECK_FAILURE_REASON,
  EMPTY_DECK_NOTION_EMPTY_PAGE_REASON,
  EMPTY_DECK_ANSWERS_NOT_LOADED_REASON,
} from '../../../../usecases/jobs/jobFailureReason';
import {
  CheckMonthlyCardLimitUseCase,
  MonthlyLimitError,
} from '../../../../usecases/users/CheckMonthlyCardLimitUseCase';
import { CompleteJobUseCase } from '../../../../usecases/jobs/CompleteJobUseCase';
import { BuildDeckForJobUseCase } from '../../../../usecases/jobs/BuildDeckForJobUseCase';
import { NotifyUserUseCase } from '../../../../usecases/jobs/NotifyUserUseCase';
import { PythonExitError } from '../../../anki/buildPythonExitError';
import { track } from '../../../../services/events/track';
import { resolveSignedInWallArm } from '../../../upload/signedInWallArm';
import type UsersRepository from '../../../../data_layer/UsersRepository';

function makeUnauthorizedError(): APIResponseError {
  const err = Object.create(APIResponseError.prototype) as APIResponseError;
  Object.assign(err, {
    name: 'APIResponseError',
    message: 'Unauthorized',
    code: APIErrorCode.Unauthorized,
    status: 401,
  });
  return err;
}

const mockDatabase = {} as any; // eslint-disable-line @typescript-eslint/no-explicit-any

const baseRequest = {
  title: 'Free user page',
  api: {} as NotionAPIWrapper,
  id: 'notion-page-id',
  owner: 'owner-1',
  isPaying: false,
  type: 'page',
  jobDbId: 42,
};

function makeRealWorkspace(): { location: string } {
  const location = path.join(
    os.tmpdir(),
    `perform-conversion-test-${randomUUID()}`
  );
  fs.mkdirSync(location, { recursive: true });
  fs.writeFileSync(path.join(location, 'deck.apkg'), 'fake-bytes');
  return { location };
}

function mockWorkspaceCreation(ws: { location: string }): void {
  (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
    return {
      execute: vi.fn().mockResolvedValue({
        ws,
        exporter: {},
        settings: {},
        bl: {},
        rules: {},
      }),
    };
  });
}

describe('performConversion — signature', () => {
  it('does not accept a res parameter (res is absent from ConversionRequest)', () => {
    expect(Object.keys(baseRequest)).not.toContain('res');
  });
});

describe('performConversion — heavy pipeline', () => {
  let errorSpy: MockInstance;
  let setJobFailedExecute: Mock;
  let markTokenInvalidMock: Mock;

  beforeEach(() => {
    vi.clearAllMocks();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(function () {
      return undefined;
    });
    vi.spyOn(console, 'info').mockImplementation(function () {
      return undefined;
    });

    setJobFailedExecute = vi.fn().mockResolvedValue(undefined);
    (SetJobFailedUseCase as Mock).mockImplementation(function () {
      return {
        execute: setJobFailedExecute,
      };
    });

    markTokenInvalidMock = vi.fn().mockResolvedValue(undefined);
    (NotionRepository as Mock).mockImplementation(function () {
      return {
        markTokenInvalid: markTokenInvalidMock,
        setReconnectEmailSent: vi.fn().mockResolvedValue(false),
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('marks job as failed when workspace creation throws', async () => {
    const boom = new Error('workspace exploded');
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(boom),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      baseRequest.id,
      baseRequest.owner,
      expect.any(String)
    );
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringMatching(/^\[conversion\] job=42 request=none failed$/),
      expect.objectContaining({
        error: expect.objectContaining({
          name: 'Error',
          message: 'workspace exploded',
        }),
      })
    );
  });

  it('tags the Notion retry log lines with the job and request', async () => {
    const api = {} as NotionAPIWrapper;
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new Error('workspace exploded')),
      };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      api,
      requestId: 'r1',
    });

    expect(api.logPrefix).toBe('[conversion] job=42 request=r1');
  });

  it('marks job as failed when no decks are created', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([]),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      baseRequest.id,
      baseRequest.owner,
      expect.stringContaining(baseRequest.id)
    );
    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'no_decks_created' }),
      })
    );
  });

  it('sets notion_token_expired reason and calls markTokenInvalid when workspace throws a 401', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(makeUnauthorizedError()),
      };
    });
    const numericOwnerRequest = { ...baseRequest, owner: '42' };

    await performConversion(mockDatabase, numericOwnerRequest);

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      numericOwnerRequest.id,
      numericOwnerRequest.owner,
      NOTION_TOKEN_EXPIRED_REASON
    );
    expect(markTokenInvalidMock).toHaveBeenCalledWith(42);
    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'notion_token_expired' }),
      })
    );
  });

  it('emits conversion_failed with reason=unknown for an unclassified workspace error', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new Error('random error')),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          source: 'notion',
          reason: 'unknown',
        }),
      })
    );
  });

  it('does not call markTokenInvalid for non-unauthorized errors', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new Error('random error')),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(markTokenInvalidMock).not.toHaveBeenCalled();
  });

  it('records the delivered cards of a truncated deck under its job type', async () => {
    mockRecordOutputStats.mockClear();
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { cardCount: 3, emptyBackCount: 1, unsupportedBlockTypes: [] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockRejectedValue(
            new MonthlyLimitError(99, 100, 3, '2026-07-01T00:00:00.000Z')
          ),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue('completed') };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      type: 'database',
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(mockRecordOutputStats).toHaveBeenCalledTimes(1);
    expect(mockRecordOutputStats).toHaveBeenCalledWith('convert:database', {
      decks: 1,
      cards: 1,
      emptyBack: 1,
    });
  });

  it('delivers a truncated deck and records the held-back count when the monthly limit leaves room', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    const decks = [{ cards: [1, 2, 3] }];
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(decks),
      };
    });
    const limitError = new MonthlyLimitError(
      99,
      100,
      3,
      '2026-07-01T00:00:00.000Z'
    );
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(limitError),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    const completeJobExecute = vi.fn().mockResolvedValue('completed');
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: completeJobExecute,
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(setJobFailedExecute).not.toHaveBeenCalled();
    expect(decks[0].cards).toEqual([1]);
    expect(completeJobExecute).toHaveBeenCalledWith(
      baseRequest.id,
      baseRequest.owner,
      1,
      undefined,
      undefined,
      undefined,
      {
        cardsDelivered: 1,
        cardsHeldBack: 2,
        limit: 100,
        resetOn: '2026-07-01T00:00:00.000Z',
      },
      undefined,
      undefined,
      undefined,
      undefined,
      {
        summary: { blocks_seen: 0, cards_created: 1, blocks_skipped: 0 },
        entries: [],
      },
      undefined,
      100
    );
    expect(track).toHaveBeenCalledWith(
      'paywall_shown',
      expect.objectContaining({
        props: expect.objectContaining({ kind: 'card_count' }),
      })
    );
    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({
          card_limit_partial: true,
          cards_held_back: 2,
        }),
      })
    );
  });

  it('carries the row-page walk skipped count into the stored conversion report', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {
            resolvedDatabasePath: {
              viaPageLinkSelfHeal: false,
              rowPageWalk: true,
              rowPagesSkipped: 3,
            },
          },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    const completeJobExecute = vi.fn().mockResolvedValue('completed');
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return { execute: completeJobExecute };
    });

    await performConversion(mockDatabase, baseRequest);

    const report = completeJobExecute.mock.calls[0][11];
    expect(report.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: 'output',
          reason_code: 'row_pages_skipped',
          count: 3,
        }),
      ])
    );
  });

  it('carries media skipped over a download limit into the job signal and the stored report', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {
            droppedAssetCount: 3,
            droppedAudioAssetCount: 1,
            oversizedAssetCount: 2,
          },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    const completeJobExecute = vi.fn().mockResolvedValue('completed');
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return { execute: completeJobExecute };
    });

    await performConversion(mockDatabase, baseRequest);

    const call = completeJobExecute.mock.calls[0];
    expect(call[4]).toBe(3);
    expect(call[12]).toBe(2);
    expect(call[11].entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          stage: 'media',
          reason_code: 'assets_dropped:audio',
          count: 1,
        }),
        expect.objectContaining({
          stage: 'media',
          reason_code: 'assets_too_large',
          count: 2,
        }),
      ])
    );
  });

  it('fails the whole job with the monthly_limit reason when there is no allowance left', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    const limitError = new MonthlyLimitError(
      100,
      100,
      3,
      '2026-07-01T00:00:00.000Z'
    );
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(limitError),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      baseRequest.id,
      baseRequest.owner,
      expect.stringContaining('"code":"monthly_limit"')
    );
    const payload = JSON.parse(setJobFailedExecute.mock.calls[0][2] as string);
    expect(payload).toMatchObject({
      code: 'monthly_limit',
      cards_used: 100,
      limit: 100,
    });
    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'monthly_limit',
          cards_used: 100,
          limit: 100,
        }),
      })
    );
  });

  it('marks job as failed with the empty-deck reason when decks have zero cards', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { emptyDeckReason: () => 'no_toggles', rescueCandidates: [] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [] }]),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      baseRequest.id,
      baseRequest.owner,
      EMPTY_DECK_FAILURE_REASON,
      { rescue_candidates: [] }
    );
  });

  it('stores the paragraphs offer on the failed job and reports it on conversion_failed', async () => {
    const offer = [
      {
        rule: 'paragraphs',
        cards: 4,
        sample: [{ front: 'Osmosis', back: 'Osmosis moves water.' }],
      },
    ];
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { emptyDeckReason: () => 'no_toggles', rescueCandidates: offer },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [] }]),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      baseRequest.id,
      baseRequest.owner,
      EMPTY_DECK_FAILURE_REASON,
      { rescue_candidates: offer }
    );
    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'empty_deck',
          empty_reason: 'no_toggles',
          rescue_offered: ['paragraphs'],
        }),
      })
    );
  });

  it('tells the person a Notion page with no blocks looks empty or unshared', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { emptyDeckReason: () => 'no_content', rescueCandidates: [] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [] }]),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      baseRequest.id,
      baseRequest.owner,
      EMPTY_DECK_NOTION_EMPTY_PAGE_REASON,
      { rescue_candidates: [] }
    );
    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'empty_deck',
          empty_reason: 'no_content',
          rescue_offered: [],
        }),
      })
    );
  });

  it('hands the rescue rule the person picked to the page walk', async () => {
    const createFlashcards = vi.fn().mockResolvedValue([{ cards: [] }]);
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { emptyDeckReason: () => 'no_toggles', rescueCandidates: [] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return { execute: createFlashcards };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      rescueRule: 'paragraphs',
    });

    expect(createFlashcards).toHaveBeenCalledWith(
      expect.objectContaining({ rescueRule: 'paragraphs' })
    );
  });

  it('records a Notion deck score with source notion and engine parser', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([
          {
            cards: [
              { name: 'What is ATP?', back: 'Adenosine triphosphate.' },
              { name: 'What is DNA?', back: 'Deoxyribonucleic acid.' },
            ],
          },
        ]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(mockRecordDeckScore).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'notion',
        engine: 'parser',
        inputFormat: 'notion',
        outcome: 'shipped',
      })
    );
  });

  it('records a no_cards score for a Notion conversion that yields no cards', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [] }]),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(mockRecordDeckScore).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'notion', outcome: 'no_cards' })
    );
  });

  it('maps a database job to the notion source, not upload', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [] }]),
      };
    });

    await performConversion(mockDatabase, { ...baseRequest, type: 'database' });

    expect(mockRecordDeckScore).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'notion' })
    );
  });

  it('emits conversion_succeeded carrying the anonymous_id threaded through the job', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue('completed'),
      };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: 'anonymous',
      anonId: 'anon-from-cookie',
    });

    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        anonymousId: 'anon-from-cookie',
        props: expect.objectContaining({ source: 'notion' }),
      })
    );
  });

  it('emits conversion_failed with the anonymous_id and empty_reason when decks have zero cards', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { emptyDeckReason: () => 'all_filtered', rescueCandidates: [] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [] }]),
      };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: 'anonymous',
      anonId: 'anon-from-cookie',
    });

    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        anonymousId: 'anon-from-cookie',
        props: expect.objectContaining({
          reason: 'empty_deck',
          empty_reason: 'all_filtered',
        }),
      })
    );
  });

  it('reports what the page walk saw on conversion_failed for an empty deck', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {
            emptyDeckReason: () => 'answers_not_loaded',
            rescueCandidates: [],
            blocksSeen: 4,
            backFetchFailedCount: 3,
            truncation: { blocksConverted: 100, subDeckRulesSkipped: false },
          },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [] }]),
      };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      api: { forbiddenBlockCount: 2 } as unknown as NotionAPIWrapper,
    });

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      baseRequest.id,
      baseRequest.owner,
      EMPTY_DECK_ANSWERS_NOT_LOADED_REASON,
      { rescue_candidates: [] }
    );
    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'empty_deck',
          empty_reason: 'answers_not_loaded',
          blocks_seen: 4,
          forbidden_block_count: 2,
          truncated: true,
          back_fetch_failed_count: 3,
        }),
      })
    );
  });

  it('records answers that did not load on a delivered deck', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { emptyBackCount: 1, backFetchFailedCount: 2 },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    const completeJobExecute = vi.fn().mockResolvedValue('completed');
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return { execute: completeJobExecute };
    });

    await performConversion(mockDatabase, baseRequest);

    const report = completeJobExecute.mock.calls[0][11];
    expect(report.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reason_code: 'empty_back', count: 1 }),
        expect.objectContaining({ reason_code: 'back_fetch_failed', count: 2 }),
      ])
    );
    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ back_fetch_failed_count: 2 }),
      })
    );
  });

  it('emits conversion_failed with reason=python_crash when the deck build throws a PythonExitError', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(
          new PythonExitError('python died', {
            kind: 'unknown',
            rawOutput: 'traceback',
            code: 1,
          })
        ),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({ reason: 'python_crash' }),
      })
    );
  });

  it.each([
    ['within the monthly limit', () => Promise.resolve(undefined)],
    [
      'over the limit with cards left, so a partial deck is built',
      () =>
        Promise.reject(
          new MonthlyLimitError(99, 100, 3, '2026-07-01T00:00:00.000Z')
        ),
    ],
  ])(
    'logs the deck-writer crash output redacted for a conversion %s',
    async (_label, checkLimit) => {
      (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({
            ws: {},
            exporter: {},
            settings: {},
            bl: {},
            rules: {},
          }),
        };
      });
      (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
        };
      });
      (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
        return {
          execute: vi.fn().mockImplementation(checkLimit),
        };
      });
      (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
        return {
          execute: vi.fn().mockRejectedValue(
            new PythonExitError('python died', {
              kind: 'unknown',
              rawOutput:
                "OSError: cannot open '/srv/ws/1/Week 3 lab notes.apkg'\nValueError: no back for 'Who wrote the cell theory'",
              code: 1,
            })
          ),
        };
      });

      const errorSpy = vi.mocked(console.error);
      errorSpy.mockClear();

      await performConversion(mockDatabase, baseRequest);

      const crashLog = errorSpy.mock.calls.find(
        ([message]) =>
          typeof message === 'string' && message.endsWith('python crash')
      );
      expect(crashLog?.[1]).toMatchObject({
        kind: 'unknown',
        code: 1,
        rawOutput:
          'OSError: cannot open [file]\nValueError: no back for [text]',
      });
    }
  );
});

describe('performConversion — signed-in wall split', () => {
  const WALL_ARM_OWNER = '42';
  const CONTROL_ARM_OWNER = '43';
  const RESET_ON = '2026-07-01T00:00:00.000Z';

  let setJobFailedExecute: Mock;
  let buildDeckExecute: Mock;
  let completeJobExecute: Mock;

  function limitCheck(outcome: () => Promise<void>) {
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockImplementation(outcome) };
    });
  }

  function overTheLimitWith(cardsUsed: number) {
    limitCheck(() =>
      Promise.reject(new MonthlyLimitError(cardsUsed, 100, 3, RESET_ON))
    );
  }

  function tracked(name: string): Array<Record<string, unknown>> {
    return vi
      .mocked(track)
      .mock.calls.filter(([event]) => event === name)
      .map(([, payload]) => payload as Record<string, unknown>);
  }

  function trackedProps(name: string): Array<Record<string, unknown>> {
    return tracked(name).map(
      (payload) => payload.props as Record<string, unknown>
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(function () {
      return undefined;
    });
    vi.spyOn(console, 'info').mockImplementation(function () {
      return undefined;
    });
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]) };
    });
    setJobFailedExecute = vi.fn().mockResolvedValue(undefined);
    (SetJobFailedUseCase as Mock).mockImplementation(function () {
      return { execute: setJobFailedExecute };
    });
    buildDeckExecute = vi
      .fn()
      .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return { execute: buildDeckExecute };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    completeJobExecute = vi.fn().mockResolvedValue('completed');
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return { execute: completeJobExecute };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sits in the arms the tests below rely on', () => {
    expect(resolveSignedInWallArm(WALL_ARM_OWNER, true)).toBe('wall');
    expect(resolveSignedInWallArm(CONTROL_ARM_OWNER, true)).toBe('control');
  });

  it('builds the cards that fit for a job queued outside the test', async () => {
    overTheLimitWith(99);

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: WALL_ARM_OWNER,
    });

    expect(setJobFailedExecute).not.toHaveBeenCalled();
    expect(completeJobExecute.mock.calls[0][6]).toEqual({
      cardsDelivered: 1,
      cardsHeldBack: 2,
      limit: 100,
      resetOn: RESET_ON,
    });
    expect(trackedProps('paywall_shown')).toEqual([
      { source: 'notion', kind: 'card_count' },
    ]);
    expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
  });

  it('fails the job with the monthly limit for the wall arm, with no partial deck', async () => {
    overTheLimitWith(99);

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: WALL_ARM_OWNER,
      wallSplitArm: 'wall',
    });

    expect(JSON.parse(setJobFailedExecute.mock.calls[0][2] as string)).toEqual({
      code: 'monthly_limit',
      cards_used: 99,
      limit: 100,
      reset_on: RESET_ON,
    });
    expect(setJobFailedExecute).toHaveBeenCalledTimes(1);
    expect(buildDeckExecute).not.toHaveBeenCalled();
    expect(completeJobExecute).not.toHaveBeenCalled();
    expect(tracked('signed_in_wall_split_exposed')).toEqual([
      {
        userId: 42,
        props: { wall_split_arm: 'wall', outcome: 'wall', source: 'notion' },
      },
    ]);
    expect(trackedProps('paywall_shown')).toEqual([
      { source: 'notion', kind: 'card_count', wall_split_arm: 'wall' },
    ]);
    expect(trackedProps('conversion_failed')).toEqual([
      expect.objectContaining({
        reason: 'monthly_limit',
        cards_used: 99,
        limit: 100,
      }),
    ]);
    expect(tracked('conversion_succeeded')).toEqual([]);
  });

  it.each([
    ['wall', WALL_ARM_OWNER, 'wall'],
    ['control', CONTROL_ARM_OWNER, 'partial'],
  ] as const)(
    'records a Notion database in the %s arm as Notion, not as an upload',
    async (wallSplitArm, owner, outcome) => {
      overTheLimitWith(99);

      await performConversion(mockDatabase, {
        ...baseRequest,
        type: 'database',
        owner,
        wallSplitArm,
      });

      expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
        { wall_split_arm: wallSplitArm, outcome, source: 'notion' },
      ]);
      expect(completeJobExecute).toHaveBeenCalledTimes(
        outcome === 'wall' ? 0 : 1
      );
    }
  );

  it('keeps the control arm on the cards that fit', async () => {
    overTheLimitWith(99);

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: CONTROL_ARM_OWNER,
      wallSplitArm: 'control',
    });

    expect(setJobFailedExecute).not.toHaveBeenCalled();
    expect(completeJobExecute.mock.calls[0][6]).toEqual({
      cardsDelivered: 1,
      cardsHeldBack: 2,
      limit: 100,
      resetOn: RESET_ON,
    });
    expect(tracked('signed_in_wall_split_exposed')).toEqual([
      {
        userId: 43,
        props: {
          wall_split_arm: 'control',
          outcome: 'partial',
          source: 'notion',
        },
      },
    ]);
    expect(trackedProps('paywall_shown')).toEqual([
      { source: 'notion', kind: 'card_count', wall_split_arm: 'control' },
    ]);
    expect(trackedProps('conversion_succeeded')).toEqual([
      expect.objectContaining({ card_limit_partial: true, cards_held_back: 2 }),
    ]);
  });

  it.each([
    ['wall', WALL_ARM_OWNER],
    ['control', CONTROL_ARM_OWNER],
  ] as const)(
    'records no exposure for the %s arm when no cards are left, where both arms fail alike',
    async (wallSplitArm, owner) => {
      overTheLimitWith(100);

      await performConversion(mockDatabase, {
        ...baseRequest,
        owner,
        wallSplitArm,
      });

      expect(setJobFailedExecute).toHaveBeenCalledTimes(1);
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
      expect(tracked('paywall_shown')).toEqual([]);
    }
  );

  it.each([
    ['wall', WALL_ARM_OWNER],
    ['control', CONTROL_ARM_OWNER],
  ] as const)(
    'delivers a throwaway-email deck cut at the per-deck cap in the %s arm and names the cap',
    async (wallSplitArm, owner) => {
      limitCheck(() =>
        Promise.reject(new MonthlyLimitError(30, 100, 3, RESET_ON, 2))
      );

      await performConversion(mockDatabase, {
        ...baseRequest,
        owner,
        wallSplitArm,
      });

      expect(setJobFailedExecute).not.toHaveBeenCalled();
      expect(completeJobExecute.mock.calls[0][6]).toEqual({
        cardsDelivered: 2,
        cardsHeldBack: 1,
        limit: 100,
        resetOn: RESET_ON,
        deckCap: 2,
      });
      expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
      expect(trackedProps('paywall_shown')).toEqual([
        { source: 'notion', kind: 'card_count' },
      ]);
    }
  );

  async function throwawayAccountAt(cardsUsed: number) {
    const actual = await vi.importActual<
      typeof import('../../../../usecases/users/CheckMonthlyCardLimitUseCase')
    >('../../../../usecases/users/CheckMonthlyCardLimitUseCase');
    const flaggedUsage = {
      getCardUsage: vi.fn().mockResolvedValue({
        cards_used: cardsUsed,
        month_started_at: null,
        disposable_email: true,
      }),
    } as unknown as UsersRepository;
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return new actual.CheckMonthlyCardLimitUseCase(flaggedUsage);
    });
  }

  it('fails a throwaway-email job cut by the month for the wall arm, as for any free account', async () => {
    await throwawayAccountAt(99);

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: WALL_ARM_OWNER,
      wallSplitArm: 'wall',
    });

    expect(
      JSON.parse(setJobFailedExecute.mock.calls[0][2] as string)
    ).toMatchObject({ code: 'monthly_limit', cards_used: 99, limit: 100 });
    expect(completeJobExecute).not.toHaveBeenCalled();
    expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
      { wall_split_arm: 'wall', outcome: 'wall', source: 'notion' },
    ]);
    expect(trackedProps('paywall_shown')).toEqual([
      { source: 'notion', kind: 'card_count', wall_split_arm: 'wall' },
    ]);
  });

  it('keeps a throwaway-email job cut by the month on the cards that fit in the control arm', async () => {
    await throwawayAccountAt(99);

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: CONTROL_ARM_OWNER,
      wallSplitArm: 'control',
    });

    expect(setJobFailedExecute).not.toHaveBeenCalled();
    expect(completeJobExecute.mock.calls[0][6]).toMatchObject({
      cardsDelivered: 1,
      cardsHeldBack: 2,
      limit: 100,
    });
    expect(completeJobExecute.mock.calls[0][6]).not.toHaveProperty('deckCap');
    expect(trackedProps('signed_in_wall_split_exposed')).toEqual([
      { wall_split_arm: 'control', outcome: 'partial', source: 'notion' },
    ]);
    expect(trackedProps('paywall_shown')).toEqual([
      { source: 'notion', kind: 'card_count', wall_split_arm: 'control' },
    ]);
  });

  it('cuts a throwaway-email Notion page with several decks to 21 cards across them', async () => {
    await throwawayAccountAt(0);
    const tenCards = () => ({ cards: Array.from({ length: 10 }, (_, i) => i) });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue([tenCards(), tenCards(), tenCards()]),
      };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: CONTROL_ARM_OWNER,
      wallSplitArm: 'control',
    });

    expect(setJobFailedExecute).not.toHaveBeenCalled();
    expect(completeJobExecute.mock.calls[0][6]).toMatchObject({
      cardsDelivered: 21,
      cardsHeldBack: 9,
      deckCap: 21,
    });
  });

  it('builds the whole deck for the wall arm when it fits', async () => {
    limitCheck(() => Promise.resolve());

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: WALL_ARM_OWNER,
      wallSplitArm: 'wall',
    });

    expect(setJobFailedExecute).not.toHaveBeenCalled();
    expect(completeJobExecute.mock.calls[0][2]).toBe(3);
    expect(tracked('signed_in_wall_split_exposed')).toEqual([]);
  });
});

describe('performConversion — signup_origin attribution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(function () {
      return undefined;
    });
    vi.spyOn(console, 'info').mockImplementation(function () {
      return undefined;
    });
    (SetJobFailedUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (NotionRepository as Mock).mockImplementation(function () {
      return {
        markTokenInvalid: vi.fn().mockResolvedValue(undefined),
        setReconnectEmailSent: vi.fn().mockResolvedValue(false),
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockSuccessfulPipeline(): void {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue('completed'),
      };
    });
  }

  it('stamps signup_origin on conversion_succeeded from the job payload', async () => {
    mockSuccessfulPipeline();

    await performConversion(mockDatabase, {
      ...baseRequest,
      signupOrigin: '/pricing',
    });

    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ signup_origin: '/pricing' }),
      })
    );
  });

  it('stamps client on conversion_succeeded for a job the app queued', async () => {
    mockSuccessfulPipeline();

    await performConversion(mockDatabase, { ...baseRequest, client: 'app' });

    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ client: 'app' }),
      })
    );
  });

  it('stamps signup_origin on conversion_failed from the job payload', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { emptyDeckReason: () => 'no_toggles', rescueCandidates: [] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [] }]),
      };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      signupOrigin: '/photo-to-deck',
    });

    expect(track).toHaveBeenCalledWith(
      'conversion_failed',
      expect.objectContaining({
        props: expect.objectContaining({
          reason: 'empty_deck',
          signup_origin: '/photo-to-deck',
        }),
      })
    );
  });

  it('emits signup_origin=null when the job payload carries no origin', async () => {
    mockSuccessfulPipeline();

    await performConversion(mockDatabase, baseRequest);

    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ signup_origin: null }),
      })
    );
  });
});

describe('performConversion — workspace cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(function () {
      return undefined;
    });
    vi.spyOn(console, 'info').mockImplementation(function () {
      return undefined;
    });

    (SetJobFailedUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (NotionRepository as Mock).mockImplementation(function () {
      return {
        markTokenInvalid: vi.fn().mockResolvedValue(undefined),
        setReconnectEmailSent: vi.fn().mockResolvedValue(false),
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('removes the workspace directory after a successful conversion', async () => {
    const ws = makeRealWorkspace();
    mockWorkspaceCreation(ws);

    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [{}, {}] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 10, key: 'k', apkg: Buffer.from('x') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue('completed'),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(fs.existsSync(ws.location)).toBe(false);
  });

  it('removes the workspace directory when the conversion fails', async () => {
    const ws = makeRealWorkspace();
    mockWorkspaceCreation(ws);

    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new Error('deck build blew up')),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(fs.existsSync(ws.location)).toBe(false);
  });

  it('records the block handler unsupported block types after a successful conversion', async () => {
    mockRecordUnsupported.mockClear();
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { unsupportedBlockTypes: ['html', 'html'] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue('completed'),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(mockRecordUnsupported).toHaveBeenCalledWith(['html', 'html']);
    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ source: 'notion' }),
      })
    );
  });

  it('does not fail the conversion when the unsupported-block write rejects', async () => {
    mockRecordUnsupported.mockRejectedValueOnce(new Error('db down'));
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { unsupportedBlockTypes: ['html'] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue('completed'),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ source: 'notion' }),
      })
    );
  });

  it('forwards the unsupported-block type counts to completeJob as a plain object', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {
            unsupportedBlockTypes: ['child_database', 'child_database'],
            unsupportedBlockTypeCounts: new Map([['child_database', 2]]),
          },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    const completeJobExecute = vi.fn().mockResolvedValue('completed');
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: completeJobExecute,
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(completeJobExecute.mock.calls[0][8]).toEqual({ child_database: 2 });
  });

  it('waits for the unsupported-block write before starting the output-stats write', async () => {
    let releaseUnsupported: () => void = () => undefined;
    const unsupportedGate = new Promise<void>((resolve) => {
      releaseUnsupported = resolve;
    });
    mockRecordUnsupported.mockReturnValueOnce(unsupportedGate);
    mockRecordOutputStats.mockClear();

    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {
            cardCount: 3,
            emptyBackCount: 0,
            unsupportedBlockTypes: ['html'],
          },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue('completed'),
      };
    });

    await performConversion(mockDatabase, baseRequest);
    await Promise.resolve();

    expect(mockRecordUnsupported).toHaveBeenCalledWith(['html']);
    expect(mockRecordOutputStats).not.toHaveBeenCalled();

    releaseUnsupported();
    await Promise.resolve();
    await Promise.resolve();

    expect(mockRecordOutputStats).toHaveBeenCalledWith(
      'convert:page',
      expect.objectContaining({ cards: 3, emptyBack: 0 })
    );
  });

  it('does not fail the conversion when the conversion-output-stats write rejects with a pool timeout', async () => {
    mockRecordOutputStats.mockRejectedValueOnce(
      new Error(
        'Knex: Timeout acquiring a connection. The pool is probably full.'
      )
    );
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { cardCount: 3, emptyBackCount: 0, unsupportedBlockTypes: [] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue('completed'),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(mockRecordOutputStats).toHaveBeenCalledWith(
      'convert:page',
      expect.objectContaining({ cards: 3, emptyBack: 0 })
    );
    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({
        props: expect.objectContaining({ source: 'notion' }),
      })
    );
  });

  it('records the cards the decks deliver, not the cards the walk built', async () => {
    mockRecordOutputStats.mockClear();
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: { cardCount: 7, emptyBackCount: 3, unsupportedBlockTypes: [] },
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue([{ cards: [1] }, { cards: [2, 3, 4] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue('completed') };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      isPaying: true,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(mockRecordOutputStats).toHaveBeenCalledWith('convert:page', {
      decks: 2,
      cards: 4,
      emptyBack: 3,
    });
  });

  it.each([
    ['page', false, 'convert:page'],
    ['database', false, 'convert:database'],
    ['conversion', false, 'convert:conversion'],
    ['google_drive', false, 'convert:google_drive'],
    ['dropbox', false, 'convert:dropbox'],
    [undefined, false, 'convert:conversion'],
    ['', false, 'convert:conversion'],
    ['not-a-job-type', false, 'convert:conversion'],
    ['page', true, 'convert:page'],
    ['database', true, 'convert:database'],
  ])(
    'records the output stats of a %s job (paying: %s) under %s',
    async (type, isPaying, expectedSource) => {
      mockRecordOutputStats.mockClear();
      (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue({
            ws: {},
            exporter: {},
            settings: {},
            bl: { cardCount: 4, emptyBackCount: 1, unsupportedBlockTypes: [] },
            rules: {},
          }),
        };
      });
      (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
        return {
          execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3, 4] }]),
        };
      });
      (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
        return { execute: vi.fn().mockResolvedValue(undefined) };
      });
      (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
        return {
          execute: vi
            .fn()
            .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
        };
      });
      (NotifyUserUseCase as Mock).mockImplementation(function () {
        return { execute: vi.fn().mockResolvedValue(undefined) };
      });
      (CompleteJobUseCase as Mock).mockImplementation(function () {
        return { execute: vi.fn().mockResolvedValue('completed') };
      });

      await performConversion(mockDatabase, {
        ...baseRequest,
        type,
        isPaying,
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(mockRecordOutputStats).toHaveBeenCalledTimes(1);
      expect(mockRecordOutputStats).toHaveBeenCalledWith(expectedSource, {
        decks: 1,
        cards: 4,
        emptyBack: 1,
      });
    }
  );
});

describe('performConversion — log correlation', () => {
  const LOGGED_PAGE_ID = '7d0c1f8e-page-object-id-3b9a';
  let errorSpy: MockInstance;
  let infoSpy: MockInstance;
  let warnSpy: MockInstance;
  let debugSpy: MockInstance;
  let setJobFailedExecute: Mock;

  beforeEach(() => {
    vi.clearAllMocks();
    errorSpy = vi.spyOn(console, 'error').mockImplementation(function () {
      return undefined;
    });
    infoSpy = vi.spyOn(console, 'info').mockImplementation(function () {
      return undefined;
    });
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(function () {
      return undefined;
    });
    debugSpy = vi.spyOn(console, 'debug').mockImplementation(function () {
      return undefined;
    });
    setJobFailedExecute = vi.fn().mockResolvedValue(undefined);
    (SetJobFailedUseCase as Mock).mockImplementation(function () {
      return {
        execute: setJobFailedExecute,
      };
    });
    (NotionRepository as Mock).mockImplementation(function () {
      return {
        markTokenInvalid: vi.fn().mockResolvedValue(undefined),
        setReconnectEmailSent: vi.fn().mockResolvedValue(false),
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function mockSuccessfulPipeline(): void {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: {},
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]),
      };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ size: 1, key: 'k', apkg: Buffer.from('') }),
      };
    });
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue('completed'),
      };
    });
  }

  it('stamps the start line with the [conversion] prefix and the db job id, and leaves the page id out', async () => {
    mockSuccessfulPipeline();
    const injectionId = 'page\ninjected-log-line';

    await performConversion(mockDatabase, {
      ...baseRequest,
      id: injectionId,
      jobDbId: 42,
      requestId: 'req-start-1',
    });

    const startCall = infoSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].startsWith('[conversion] job=42') &&
        call[0].endsWith('started')
    );
    expect(startCall).toBeDefined();
    expect(startCall?.[0]).toBe(
      '[conversion] job=42 request=req-start-1 started'
    );
    expect(startCall?.[0]).not.toContain('injected-log-line');
    expect(startCall).toHaveLength(1);
  });

  function everyLoggedLine(): string {
    return [errorSpy, infoSpy, warnSpy, debugSpy]
      .flatMap((spy) => spy.mock.calls)
      .map((call) => inspect(call, { depth: 10 }))
      .join('\n');
  }

  it.each([
    [
      'successful',
      () => {
        mockSuccessfulPipeline();
      },
    ],
    [
      'failed',
      () => {
        (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
          return {
            execute: vi.fn().mockRejectedValue(new Error('random error')),
          };
        });
      },
    ],
    [
      'crashed',
      () => {
        mockSuccessfulPipeline();
        (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
          return {
            execute: vi.fn().mockRejectedValue(
              new PythonExitError('python died', {
                kind: 'unknown',
                rawOutput: 'ValueError: no back',
                code: 1,
              })
            ),
          };
        });
      },
    ],
  ])(
    'keeps the page id out of every line of a %s conversion, with the job and request ids kept',
    async (_outcome, arrange) => {
      arrange();

      await performConversion(mockDatabase, {
        ...baseRequest,
        id: LOGGED_PAGE_ID,
        jobDbId: 42,
        requestId: 'req-ids-4',
      });

      const logged = everyLoggedLine();
      expect(logged).toContain('[conversion] job=42 request=req-ids-4');
      expect(logged).not.toContain(LOGGED_PAGE_ID);
    }
  );

  it('logs a failed conversion without the workspace path, keeping the error class and code', async () => {
    const workspaceId = '3f2b8c1e-9d4a-4e6f-8b7c-1a2d3e4f5a6b';
    const failure = Object.assign(
      new Error(
        `ENOENT: no such file or directory, open '/tmp/workspaces/${workspaceId}/deck.apkg'`
      ),
      { code: 'ENOENT' }
    );
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockRejectedValue(failure) };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      id: LOGGED_PAGE_ID,
      jobDbId: 42,
      requestId: 'req-fail-6',
    });

    const failedCall = errorSpy.mock.calls.find(
      ([message]) => typeof message === 'string' && message.endsWith(' failed')
    );
    expect(failedCall?.[0]).toBe(
      '[conversion] job=42 request=req-fail-6 failed'
    );
    expect(failedCall?.[1]).toEqual({
      error: expect.objectContaining({
        name: 'Error',
        code: 'ENOENT',
        message:
          "ENOENT: no such file or directory, open '/tmp/workspaces/<redacted>/deck.apkg'",
      }),
    });
    expect(everyLoggedLine()).not.toContain(workspaceId);
  });

  it('logs a failed workspace cleanup without the page id or the workspace path', async () => {
    mockSuccessfulPipeline();
    const ws = makeRealWorkspace();
    mockWorkspaceCreation(ws);
    const rmSpy = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
      throw Object.assign(
        new Error(`EACCES: permission denied, rmdir '${ws.location}'`),
        { code: 'EACCES' }
      );
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      id: LOGGED_PAGE_ID,
      jobDbId: 42,
      requestId: 'req-clean-5',
    });
    rmSpy.mockRestore();
    fs.rmSync(ws.location, { recursive: true, force: true });

    const cleanupCall = errorSpy.mock.calls.find(
      ([message]) =>
        typeof message === 'string' &&
        message.endsWith('workspace cleanup failed')
    );
    expect(cleanupCall).toEqual([
      '[conversion] job=42 request=req-clean-5 workspace cleanup failed',
      { name: 'Error', code: 'EACCES' },
    ]);
    expect(everyLoggedLine()).not.toContain(ws.location);
    expect(everyLoggedLine()).not.toContain(LOGGED_PAGE_ID);
  });

  it('emits a completion line carrying the db job id and request id so duration can be derived', async () => {
    mockSuccessfulPipeline();

    await performConversion(mockDatabase, {
      ...baseRequest,
      jobDbId: 42,
      requestId: 'req-done-2',
    });

    const completedCall = infoSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].startsWith('[conversion] job=42 request=req-done-2 completed')
    );
    expect(completedCall).toBeDefined();
    expect(completedCall?.[0]).toContain('cards=3');
    expect(completedCall?.[0]).toContain('duration_ms=');
  });

  it('hoists the request id into the failure message string, not onto its own object key', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(new Error('random error')),
      };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      jobDbId: 42,
      requestId: 'req-fail-3',
    });

    const failedCall = errorSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' && call[0].startsWith('[conversion] job=42')
    );
    expect(failedCall?.[0]).toBe(
      '[conversion] job=42 request=req-fail-3 failed'
    );
    expect(failedCall?.[1]).not.toHaveProperty('requestId');
  });

  it('still marks the job failed when marking the notion token invalid throws', async () => {
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockRejectedValue(makeUnauthorizedError()),
      };
    });
    (NotionRepository as Mock).mockImplementation(function () {
      return {
        markTokenInvalid: vi.fn().mockRejectedValue(new Error('db blip')),
        setReconnectEmailSent: vi.fn().mockResolvedValue(false),
      };
    });

    await performConversion(mockDatabase, {
      ...baseRequest,
      owner: '42',
      jobDbId: 42,
    });

    expect(setJobFailedExecute).toHaveBeenCalledWith(
      baseRequest.id,
      '42',
      NOTION_TOKEN_EXPIRED_REASON
    );
  });
});

describe('performConversion — deck-ready email', () => {
  let setJobFailedExecute: Mock;
  let completeJobExecute: Mock;
  let errorSpy: MockInstance;

  beforeEach(async () => {
    vi.clearAllMocks();
    sendgridSend.mockReset();
    sendgridSend.mockResolvedValue([{ statusCode: 202 }, {}]);
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    const { NotifyUserUseCase: RealNotifyUserUseCase } = await vi.importActual<
      typeof import('../../../../usecases/jobs/NotifyUserUseCase')
    >('../../../../usecases/jobs/NotifyUserUseCase');
    const { EmailService } = await vi.importActual<
      typeof import('../../../../services/EmailService/EmailService')
    >('../../../../services/EmailService/EmailService');
    const usersRepository = {
      getEmailById: vi.fn().mockResolvedValue('learner@example.com'),
    } as unknown as UsersRepository;
    (NotifyUserUseCase as Mock).mockImplementation(function () {
      return new RealNotifyUserUseCase(
        usersRepository,
        () => new EmailService('test-key', 'sender@example.com')
      );
    });

    setJobFailedExecute = vi.fn().mockResolvedValue(undefined);
    (SetJobFailedUseCase as Mock).mockImplementation(function () {
      return { execute: setJobFailedExecute };
    });
    completeJobExecute = vi.fn().mockResolvedValue('completed');
    (CompleteJobUseCase as Mock).mockImplementation(function () {
      return { execute: completeJobExecute };
    });
    (CreateJobWorkSpaceUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          ws: {},
          exporter: {},
          settings: {},
          bl: {},
          rules: { EMAIL_NOTIFICATION: true },
        }),
      };
    });
    (CreateFlashcardsForJobUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue([{ cards: [1, 2, 3] }]) };
    });
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return { execute: vi.fn().mockResolvedValue(undefined) };
    });
    (BuildDeckForJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue({
          size: 1,
          key: 'k',
          apkg: Buffer.from('apkg'),
        }),
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('names the deck by the page title, not the Notion page id', async () => {
    await performConversion(mockDatabase, baseRequest);

    expect(sendgridSend).toHaveBeenCalledTimes(1);
    const msg = sendgridSend.mock.calls[0][0] as {
      subject: string;
      html: string;
      attachments: { filename: string }[];
    };
    expect(msg.subject).toBe('Your «Free user page» deck is ready');
    expect(msg.html).not.toContain(baseRequest.id);
    expect(msg.attachments[0].filename).toBe('Free user page.apkg');
  });

  it('states the delivered count when the monthly limit cuts the deck', async () => {
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockRejectedValue(
            new MonthlyLimitError(99, 100, 1, '2026-07-01T00:00:00.000Z')
          ),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    const msg = sendgridSend.mock.calls[0][0] as { text: string };
    expect(msg.text).toBe(
      'Your deck is ready: Free user page, 1 card. It is attached to this email.'
    );
  });

  it('sends no email when the monthly limit refuses the job', async () => {
    (CheckMonthlyCardLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockRejectedValue(
            new MonthlyLimitError(100, 100, 0, '2026-07-01T00:00:00.000Z')
          ),
      };
    });

    await performConversion(mockDatabase, baseRequest);

    expect(setJobFailedExecute).toHaveBeenCalledTimes(1);
    expect(sendgridSend).not.toHaveBeenCalled();
  });

  it('completes the job before sending the email', async () => {
    await performConversion(mockDatabase, baseRequest);

    expect(completeJobExecute.mock.invocationCallOrder[0]).toBeLessThan(
      sendgridSend.mock.invocationCallOrder[0]
    );
  });

  it('leaves the job completed when the provider refuses the email', async () => {
    sendgridSend.mockRejectedValue(
      Object.assign(new Error('Forbidden'), { code: 403 })
    );

    await performConversion(mockDatabase, baseRequest);

    expect(sendgridSend).toHaveBeenCalledTimes(1);
    expect(completeJobExecute).toHaveBeenCalledTimes(1);
    expect(setJobFailedExecute).not.toHaveBeenCalled();
    expect(track).toHaveBeenCalledWith(
      'conversion_succeeded',
      expect.objectContaining({ userId: null })
    );
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(
      'learner@example.com'
    );
  });
});
