import { vi, type Mock } from 'vitest';
import express from 'express';
import { AxiosError, AxiosHeaders } from 'axios';
import { inspect } from 'node:util';
import {
  APIErrorCode,
  APIResponseError,
  UnknownHTTPResponseError,
} from '@notionhq/client';
import NotionController from './NotionController';
import NotionService from '../services/NotionService';
import {
  InProgressJobError,
  JobLimitError,
} from '../lib/storage/jobs/helpers/errors';
import { INotionRepository } from '../data_layer/NotionRespository';
import { IEmailService } from '../services/EmailService/EmailService';
import UsersRepository from '../data_layer/UsersRepository';
import {
  ConversionChildCrashedError,
  NOTION_RESUMING_REASON,
  WORKER_INTERRUPTED_REASON,
} from '../lib/workerTermination';
import { CONVERSION_PROCESS_CRASHED_REASON } from '../usecases/jobs/jobFailureReason';
import {
  __resetFeatureFlagModuleForTests,
  __setFeatureFlagDependencies,
} from '../lib/featureFlags/getFeatureFlag';
import { SIGNED_IN_WALL_SPLIT_FLAG } from '../lib/featureFlags/signedInWallSplit';

vi.mock('../lib/conversionPool', () => ({
  __esModule: true,
  runConversion: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../services/events/track', () => ({
  __esModule: true,
  track: vi.fn(),
}));
vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));
const heldCredits = vi.hoisted(() => ({
  giftGrant: null as null | { id: number },
  purchased: 0,
}));
vi.mock('../data_layer/createAiGiftReaders', () => ({
  createAiGiftReaders: () => ({
    findGrant: async () => heldCredits.giftGrant,
  }),
}));
vi.mock('../data_layer/createAiCreditReaders', () => ({
  createAiCreditReaders: () => ({
    sumActivePurchasedCredits: async () => heldCredits.purchased,
  }),
}));
vi.mock('../data_layer/JobRepository');
vi.mock('../usecases/jobs/FindOrCreateJobUseCase');
vi.mock('../usecases/jobs/ClaimJobForRestartUseCase');
vi.mock('../usecases/jobs/CheckJobLimitUseCase');
vi.mock('../usecases/jobs/CheckRoomForNewJobUseCase');
vi.mock('../usecases/jobs/CancelJobUseCase');

import { runConversion } from '../lib/conversionPool';
import { track } from '../services/events/track';
import JobRepository from '../data_layer/JobRepository';
import { FindOrCreateJobUseCase } from '../usecases/jobs/FindOrCreateJobUseCase';
import { ClaimJobForRestartUseCase } from '../usecases/jobs/ClaimJobForRestartUseCase';
import { CheckJobLimitUseCase } from '../usecases/jobs/CheckJobLimitUseCase';
import { CheckRoomForNewJobUseCase } from '../usecases/jobs/CheckRoomForNewJobUseCase';
import { CancelJobUseCase } from '../usecases/jobs/CancelJobUseCase';

function buildNotionRepo(
  overrides: Partial<INotionRepository> = {}
): INotionRepository {
  return {
    getNotionData: vi.fn(),
    saveNotionToken: vi.fn(),
    getNotionToken: vi.fn(),
    deleteBlocksByOwner: vi.fn(),
    deleteNotionData: vi.fn(),
    markTokenInvalid: vi.fn().mockResolvedValue(undefined),
    clearTokenInvalid: vi.fn(),
    setReconnectEmailSent: vi.fn().mockResolvedValue(true),
    isBotHeldByAnotherOwner: vi.fn().mockResolvedValue(false),
    ...overrides,
  };
}

function buildEmailService(): IEmailService {
  return {
    sendConversionEmail: vi.fn(),
    sendConversionLinkEmail: vi.fn(),
    sendContactEmail: vi.fn(),
    sendSubscriptionCancelledEmail: vi.fn(),
    sendSubscriptionScheduledCancellationEmail: vi.fn(),
    sendSubscriptionResumingSoonEmail: vi.fn().mockResolvedValue(undefined),
    sendMagicLinkEmail: vi.fn(),
    sendInactivityWarningEmail: vi.fn(),
    sendPassEndingEmail: vi.fn(),
    sendSemesterPassEndingEmail: vi.fn(),
    sendSemesterRenewalEmail: vi.fn(),
    sendParserCanaryAlert: vi.fn(),
    sendAiSpendAlertEmail: vi.fn(),
    sendOpsAlertEmail: vi.fn(),
    sendNotionReconnectEmail: vi.fn().mockResolvedValue(undefined),
    sendSubscriptionClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    sendPassClaimConfirmation: vi.fn().mockResolvedValue(undefined),
    sendAnonymousPassClaimEmail: vi.fn().mockResolvedValue(undefined),
    sendContactConfirmationEmail: vi.fn().mockResolvedValue(undefined),
    sendSubscriptionRecoveryEmail: vi.fn().mockResolvedValue(undefined),
    sendConfirmEmailNotice: vi.fn().mockResolvedValue(undefined),
    sendConfirmEmailFollowUp: vi.fn().mockResolvedValue(undefined),
    isRecipientSuppressed: vi.fn().mockResolvedValue(false),
    sendEmailChangeConfirmationEmail: vi.fn().mockResolvedValue(undefined),
    sendEmailChangeNotificationEmail: vi.fn().mockResolvedValue(undefined),
    sendAccountDeletionCodeEmail: vi.fn().mockResolvedValue(undefined),
    sendAccountDeletedNoticeEmail: vi.fn().mockResolvedValue(undefined),
    sendLowRatingFeedbackEmail: vi.fn().mockResolvedValue(undefined),
  };
}

function buildUsersRepo(): UsersRepository {
  return {
    getEmailById: vi.fn().mockResolvedValue(undefined),
  } as unknown as UsersRepository;
}

describe('NotionController', () => {
  let service: NotionService;
  let controller: NotionController;
  let req: Partial<express.Request>;
  let res: Partial<express.Response>;

  const pageId = '363e39e6-3d46-4414-9af9-0fccf8c8d913';

  const buildApi = (overrides: Record<string, unknown> = {}) =>
    ({
      listBlocksPage: vi.fn().mockResolvedValue({
        results: [],
        next_cursor: null,
        has_more: false,
      }),
      getPage: vi.fn().mockResolvedValue(null),
      ...overrides,
    }) as any;

  function setupConvertMocks({
    created = true,
    claimed = true,
    withinLimit = true,
    jobStatus = 'started',
  }: {
    created?: boolean;
    claimed?: boolean;
    withinLimit?: boolean;
    jobStatus?: string;
  } = {}) {
    (
      JobRepository as unknown as { TERMINAL_STATUSES: string[] }
    ).TERMINAL_STATUSES = ['done', 'failed', 'cancelled', 'interrupted'];
    (JobRepository as unknown as Mock).mockImplementation(function () {
      return {};
    });
    (FindOrCreateJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi
          .fn()
          .mockResolvedValue({ job: { id: 77, status: jobStatus }, created }),
      };
    });
    (ClaimJobForRestartUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(claimed),
      };
    });
    (CheckJobLimitUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(withinLimit),
      };
    });
    (CheckRoomForNewJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(true),
      };
    });
    (CancelJobUseCase as Mock).mockImplementation(function () {
      return {
        execute: vi.fn().mockResolvedValue(undefined),
      };
    });
    (runConversion as Mock).mockResolvedValue(undefined);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    service = {
      getNotionAPI: vi.fn(),
    } as any;
    controller = new NotionController(service);
    req = {
      params: { id: pageId },
      query: {},
    };
    res = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
      locals: { owner: 'owner1' },
    } as any;
  });

  it('returns blocks even when id refers to a block instead of a page', async () => {
    const validationError = new APIResponseError({
      code: APIErrorCode.ValidationError,
      message: `Provided ID ${pageId} is a block, not a page. Use the retrieve block API instead`,
      status: 400,
      rawBodyText: '',
      headers: {},
    } as any);

    const api = buildApi({
      listBlocksPage: vi.fn().mockResolvedValue({
        results: [],
        next_cursor: null,
        has_more: false,
      }),
      getPage: vi.fn().mockRejectedValue(validationError),
    });
    (service.getNotionAPI as Mock).mockResolvedValue(api);

    await controller.previewPage(
      req as express.Request,
      res as express.Response
    );

    expect(res.json).toHaveBeenCalledWith({
      blocks: [],
      nextCursor: null,
      hasMore: false,
    });
    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(res.status).not.toHaveBeenCalledWith(500);
  });

  it('previews a bookmark with a javascript: URL as text and keeps an https bookmark a link', async () => {
    const bookmark = (id: string, url: string) => ({
      object: 'block',
      id,
      type: 'bookmark',
      has_children: false,
      bookmark: { url, caption: [] },
    });
    const api = buildApi({
      listBlocksPage: vi.fn().mockResolvedValue({
        results: [
          bookmark('unsafe', "javascript:alert('preview')"),
          bookmark('safe', 'https://example.com/'),
        ],
        next_cursor: null,
        has_more: false,
      }),
    });
    (service.getNotionAPI as Mock).mockResolvedValue(api);

    await controller.previewPage(
      req as express.Request,
      res as express.Response
    );

    const payload = (res.json as Mock).mock.calls[0][0];
    expect(
      payload.blocks.map((block: { id: string; html: string }) => [
        block.id,
        block.html,
      ])
    ).toEqual([
      ['unsafe', '<p>javascript:alert(&#39;preview&#39;)</p>'],
      [
        'safe',
        '<p><a href="https://example.com/" target="_blank" rel="noreferrer">https://example.com/</a></p>',
      ],
    ]);
  });

  it('flags the connection and answers reconnect when Notion rejects the token on preview', async () => {
    const unauthorized = new APIResponseError({
      code: APIErrorCode.Unauthorized,
      message: 'API token is invalid.',
      status: 401,
      rawBodyText: '',
      headers: {},
    } as any);
    (service.getNotionAPI as Mock).mockResolvedValue(
      buildApi({ listBlocksPage: vi.fn().mockRejectedValue(unauthorized) })
    );
    const notionRepo = buildNotionRepo();
    controller = new NotionController(
      service,
      notionRepo,
      buildUsersRepo(),
      buildEmailService()
    );
    res = { ...res, locals: { owner: 42 } } as any;

    await controller.previewPage(
      req as express.Request,
      res as express.Response
    );

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'notion_unauthorized' })
    );
    await vi.waitFor(() =>
      expect(notionRepo.markTokenInvalid).toHaveBeenCalledWith(42)
    );
    expect(track).toHaveBeenCalledWith('notion_token_invalidated', {
      userId: 42,
      props: { source: 'preview' },
    });
  });

  it('flags the connection when Notion rejects the token on a database query', async () => {
    const unauthorized = new APIResponseError({
      code: APIErrorCode.Unauthorized,
      message: 'API token is invalid.',
      status: 401,
      rawBodyText: '',
      headers: {},
    } as any);
    (service.getNotionAPI as Mock).mockResolvedValue(
      buildApi({ queryDatabase: vi.fn().mockRejectedValue(unauthorized) })
    );
    const notionRepo = buildNotionRepo();
    controller = new NotionController(
      service,
      notionRepo,
      buildUsersRepo(),
      buildEmailService()
    );
    res = { ...res, locals: { owner: 42 } } as any;

    await controller.queryDatabase(
      req as express.Request,
      res as express.Response
    );

    expect(res.status).toHaveBeenCalledWith(401);
    await vi.waitFor(() =>
      expect(notionRepo.markTokenInvalid).toHaveBeenCalledWith(42)
    );
  });

  it('still answers when flagging the dead token fails', async () => {
    const unauthorized = new APIResponseError({
      code: APIErrorCode.Unauthorized,
      message: 'API token is invalid.',
      status: 401,
      rawBodyText: '',
      headers: {},
    } as any);
    (service.getNotionAPI as Mock).mockResolvedValue(
      buildApi({ listBlocksPage: vi.fn().mockRejectedValue(unauthorized) })
    );
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const notionRepo = buildNotionRepo({
      markTokenInvalid: vi.fn().mockRejectedValue(new Error('db down')),
    });
    controller = new NotionController(
      service,
      notionRepo,
      buildUsersRepo(),
      buildEmailService()
    );

    await controller.previewPage(
      req as express.Request,
      res as express.Response
    );

    expect(res.status).toHaveBeenCalledWith(401);
    await vi.waitFor(() =>
      expect(logged).toHaveBeenCalledWith(
        '[notion] could not flag the dead token',
        expect.any(Error)
      )
    );
    logged.mockRestore();
  });

  it('answers a Notion outage on preview without flagging the connection', async () => {
    const outage = Object.assign(
      Object.create(UnknownHTTPResponseError.prototype),
      {
        name: 'UnknownHTTPResponseError',
        message: '<html>522</html>',
        code: 'notionhq_client_response_error',
        status: 522,
        headers: {},
      }
    );
    (service.getNotionAPI as Mock).mockResolvedValue(
      buildApi({ listBlocksPage: vi.fn().mockRejectedValue(outage) })
    );
    const notionRepo = buildNotionRepo();
    controller = new NotionController(
      service,
      notionRepo,
      buildUsersRepo(),
      buildEmailService()
    );

    await controller.previewPage(
      req as express.Request,
      res as express.Response
    );

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'notion_unavailable' })
    );
    expect(notionRepo.markTokenInvalid).not.toHaveBeenCalled();
  });

  it('skips getPage entirely when parent=block is passed', async () => {
    const getPage = vi.fn();
    const api = buildApi({ getPage });
    (service.getNotionAPI as Mock).mockResolvedValue(api);
    req.query = { parent: 'block' };

    await controller.previewPage(
      req as express.Request,
      res as express.Response
    );

    expect(getPage).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalled();
  });

  it('includes page title when id refers to a real page', async () => {
    const api = buildApi({
      getPage: vi.fn().mockResolvedValue({
        object: 'page',
        id: pageId,
        parent: { type: 'workspace', workspace: true },
        properties: {
          title: {
            id: 'title',
            type: 'title',
            title: [
              {
                type: 'text',
                plain_text: 'My Page',
                text: { content: 'My Page', link: null },
                annotations: {
                  bold: false,
                  italic: false,
                  strikethrough: false,
                  underline: false,
                  code: false,
                  color: 'default',
                },
                href: null,
              },
            ],
          },
        },
        url: 'https://notion.so/My-Page',
        created_time: '',
        last_edited_time: '',
        created_by: { id: 'u', object: 'user' },
        last_edited_by: { id: 'u', object: 'user' },
        cover: null,
        icon: null,
        archived: false,
        in_trash: false,
      }),
    });
    (service.getNotionAPI as Mock).mockResolvedValue(api);

    await controller.previewPage(
      req as express.Request,
      res as express.Response
    );

    const payload = (res.json as Mock).mock.calls[0]?.[0];
    expect(payload.pageTitle).toBe('My Page');
    expect(payload.pageUrl).toBe('https://notion.so/My-Page');
  });

  describe('convert', () => {
    beforeEach(() => {
      req = {
        body: { id: 'page-abc', title: 'Test Page', type: 'page' },
        params: {},
        query: {},
      };
      (service.getNotionAPI as Mock).mockResolvedValue(buildApi());
      vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
        cards_used: 0,
        month_started_at: new Date(),
        disposable_email: false,
      });
    });

    afterEach(() => {
      (UsersRepository.prototype.getCardUsage as Mock).mockRestore?.();
    });

    it('returns 402 monthly_limit and starts no job when a free user is over the limit', async () => {
      setupConvertMocks();
      vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
        cards_used: 200,
        month_started_at: new Date(),
        disposable_email: false,
      });

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'monthly_limit', limit: 100 })
      );
      expect(runConversion).not.toHaveBeenCalled();
    });

    it('tells a free user over the limit how many cards they used and when the month resets', async () => {
      setupConvertMocks();
      vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
        cards_used: 104,
        month_started_at: new Date(),
        disposable_email: false,
      });

      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-11-20T09:00:00Z'));
      await controller
        .convert(req as express.Request, res as express.Response)
        .finally(() => vi.useRealTimers());

      expect(res.json).toHaveBeenCalledWith({
        reason: 'monthly_limit',
        code: 'monthly_limit',
        cards_used: 104,
        limit: 100,
        reset_on: '2026-12-01T00:00:00.000Z',
      });
    });

    it.each(['page', 'database'])(
      'tracks a Notion %s conversion over the limit as conversion_failed from notion',
      async (type) => {
        setupConvertMocks();
        req.body = { ...req.body, type };
        res.locals = { ...res.locals, owner: '42' };
        vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
          cards_used: 200,
          month_started_at: new Date(),
          disposable_email: false,
        });

        await controller.convert(
          req as express.Request,
          res as express.Response
        );

        expect(track).toHaveBeenCalledWith('conversion_failed', {
          userId: 42,
          anonymousId: null,
          props: expect.objectContaining({
            source: 'notion',
            reason: 'monthly_limit',
            cards_used: 200,
            limit: 100,
          }),
        });
      }
    );

    it.each([
      ['granted', 'anon-notion-limit'],
      ['denied', null],
    ])(
      'records the over-limit Notion conversion_failed with the anon id only when consent is %s',
      async (consent, expectedAnonymousId) => {
        setupConvertMocks();
        req.cookies = { anon_id: 'anon-notion-limit', cookie_consent: consent };
        res.locals = { ...res.locals, owner: '42' };
        vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
          cards_used: 200,
          month_started_at: new Date(),
          disposable_email: false,
        });

        await controller.convert(
          req as express.Request,
          res as express.Response
        );

        expect(res.status).toHaveBeenCalledWith(402);
        expect(track).toHaveBeenCalledWith(
          'conversion_failed',
          expect.objectContaining({
            userId: 42,
            anonymousId: expectedAnonymousId,
            props: expect.objectContaining({ reason: 'monthly_limit' }),
          })
        );
      }
    );

    it('starts the job for a throwaway-email account while the month has room', async () => {
      setupConvertMocks();
      vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
        cards_used: 90,
        month_started_at: new Date(),
        disposable_email: true,
      });

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(202);
      expect(runConversion).toHaveBeenCalled();
    });

    it('refuses a throwaway-email account once the month is used, like any free account', async () => {
      setupConvertMocks();
      vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
        cards_used: 100,
        month_started_at: new Date(),
        disposable_email: true,
      });

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 'monthly_limit',
          cards_used: 100,
          limit: 100,
        })
      );
      expect(runConversion).not.toHaveBeenCalled();
    });

    it('skips the usage read for a throwaway-email account that pays', async () => {
      setupConvertMocks();
      const usage = vi
        .spyOn(UsersRepository.prototype, 'getCardUsage')
        .mockResolvedValue({
          cards_used: 200,
          month_started_at: new Date(),
          disposable_email: true,
        });
      res.locals = { ...res.locals, subscriber: true };

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(202);
      expect(usage).not.toHaveBeenCalled();
    });

    it('returns 202 with jobId on happy path', async () => {
      setupConvertMocks();

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(202);
      expect(res.json).toHaveBeenCalledWith({ jobId: 77, restarted: false });
    });

    it('threads signup_origin from the first_touch cookie into the runConversion payload', async () => {
      setupConvertMocks();
      req.cookies = {
        first_touch: JSON.stringify({ landingPath: '/pricing' }),
      };

      await controller.convert(req as express.Request, res as express.Response);

      expect(runConversion).toHaveBeenCalledWith(
        expect.objectContaining({ signupOrigin: '/pricing' })
      );
    });

    it.each([
      ['granted consent', 'granted', 'anon-notion'],
      ['declined', 'denied', undefined],
    ])(
      'hands the job and upload_started the anonymous id only when the visitor %s',
      async (_label, consent, expectedAnonId) => {
        setupConvertMocks();
        req.cookies = { anon_id: 'anon-notion', cookie_consent: consent };

        await controller.convert(
          req as express.Request,
          res as express.Response
        );

        expect(runConversion).toHaveBeenCalledWith(
          expect.objectContaining({ anonId: expectedAnonId })
        );
        expect(track).toHaveBeenCalledWith(
          'upload_started',
          expect.objectContaining({ anonymousId: expectedAnonId ?? null })
        );
      }
    );

    it('passes signupOrigin=null into the runConversion payload when no first_touch cookie is present', async () => {
      setupConvertMocks();

      await controller.convert(req as express.Request, res as express.Response);

      expect(runConversion).toHaveBeenCalledWith(
        expect.objectContaining({ signupOrigin: null })
      );
    });

    it('marks the runConversion payload when the app sends source=app', async () => {
      setupConvertMocks();
      req.body = { ...req.body, source: 'app' };

      await controller.convert(req as express.Request, res as express.Response);

      expect(runConversion).toHaveBeenCalledWith(
        expect.objectContaining({ client: 'app' })
      );
    });

    it('leaves a web conversion unmarked', async () => {
      setupConvertMocks();

      await controller.convert(req as express.Request, res as express.Response);

      expect((runConversion as Mock).mock.calls[0][0]).not.toHaveProperty(
        'client'
      );
    });

    it('threads a picked rescue rule into the runConversion payload', async () => {
      setupConvertMocks();
      req.body = { ...req.body, rescueRule: 'paragraphs' };

      await controller.convert(req as express.Request, res as express.Response);

      expect(runConversion).toHaveBeenCalledWith(
        expect.objectContaining({ rescueRule: 'paragraphs' })
      );
    });

    it('sends no rescue rule when the request carries none, as iOS and search do', async () => {
      setupConvertMocks();

      await controller.convert(req as express.Request, res as express.Response);

      expect(runConversion).toHaveBeenCalledWith(
        expect.objectContaining({ rescueRule: undefined })
      );
    });

    it.each([
      ['toString'],
      ['ai'],
      [42],
      ['next-line'],
      ['labels'],
      ['line-break'],
      ['term-definition'],
    ])(
      'drops a rescue rule outside the vocabulary (%s)',
      async (rescueRule) => {
        setupConvertMocks();
        req.body = { ...req.body, rescueRule };

        await controller.convert(
          req as express.Request,
          res as express.Response
        );

        expect(runConversion).toHaveBeenCalledWith(
          expect.objectContaining({ rescueRule: undefined })
        );
      }
    );

    it('threads res.locals.requestId into the runConversion payload so worker logs join the request', async () => {
      setupConvertMocks();
      res.locals = { owner: 'owner1', requestId: 'req-abc-123' };

      await controller.convert(req as express.Request, res as express.Response);

      expect(runConversion).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'req-abc-123' })
      );
    });

    describe('while the signed-in wall split runs', () => {
      const BROWSER =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
      const NATIVE_APP = '2anki/42 CFNetwork/1568.200.51 Darwin/24.1.0';

      function splitFlag(on: boolean) {
        __setFeatureFlagDependencies({
          repository: {
            getAll: () => Promise.resolve([]),
            get: (key: string) =>
              Promise.resolve(key === SIGNED_IN_WALL_SPLIT_FLAG ? on : null),
            set: () => Promise.resolve(null),
          },
        });
      }

      async function queuedRequest(
        owner: string,
        userAgent: string,
        locals: Record<string, unknown> = {}
      ): Promise<Record<string, unknown>> {
        setupConvertMocks();
        req.headers = { 'user-agent': userAgent };
        res.locals = { owner, ...locals };
        await controller.convert(
          req as express.Request,
          res as express.Response
        );
        return (runConversion as Mock).mock.calls[0][0];
      }

      afterEach(() => {
        __resetFeatureFlagModuleForTests();
        heldCredits.giftGrant = null;
        heldCredits.purchased = 0;
      });

      it.each([
        ['42', 'wall'],
        ['43', 'control'],
      ])(
        'queues the job of free account %s from a browser in the %s arm',
        async (owner, arm) => {
          splitFlag(true);

          const queued = await queuedRequest(owner, BROWSER);

          expect(queued.wallSplitArm).toBe(arm);
        }
      );

      it.each([
        ['a gift holder', () => (heldCredits.giftGrant = { id: 3 })],
        ['a pack holder', () => (heldCredits.purchased = 250)],
      ])(
        'queues %s in the wall arm with no arm, so it keeps the cards that fit',
        async (_label, holdCredits) => {
          splitFlag(true);
          holdCredits();

          const queued = await queuedRequest('42', BROWSER);

          expect(queued).not.toHaveProperty('wallSplitArm');
          expect(track).not.toHaveBeenCalledWith(
            'signed_in_wall_split_exposed',
            expect.anything()
          );
        }
      );

      it('queues the job with no arm while the flag is off', async () => {
        splitFlag(false);

        const queued = await queuedRequest('42', BROWSER);

        expect(queued).not.toHaveProperty('wallSplitArm');
      });

      it('queues a native app job with no arm', async () => {
        splitFlag(true);

        const queued = await queuedRequest('42', NATIVE_APP);

        expect(queued).not.toHaveProperty('wallSplitArm');
      });

      it('queues a paying account with no arm', async () => {
        splitFlag(true);

        const queued = await queuedRequest('42', BROWSER, {
          subscriber: true,
        });

        expect(queued).not.toHaveProperty('wallSplitArm');
      });

      it('asks a job in an arm to start over after a pool drain, since the job row does not keep the arm', async () => {
        splitFlag(true);
        setupConvertMocks();
        req.headers = { 'user-agent': BROWSER };
        res.locals = { owner: '42' };
        const updateJobStatus = vi.fn().mockResolvedValue(undefined);
        (JobRepository as unknown as Mock).mockImplementation(function () {
          return { updateJobStatus };
        });
        vi.spyOn(console, 'info').mockImplementation(() => undefined);
        (runConversion as Mock).mockRejectedValue(
          new Error('Terminating worker thread')
        );

        await controller.convert(
          req as express.Request,
          res as express.Response
        );
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(updateJobStatus).toHaveBeenCalledWith(
          'page-abc',
          '42',
          'interrupted',
          WORKER_INTERRUPTED_REASON
        );
      });

      it.each([
        ['a native app job', NATIVE_APP, {}],
        ['a paying browser job', BROWSER, { subscriber: true }],
      ])(
        'marks %s the pool drain interrupted to start again on its own',
        async (_label, userAgent, locals) => {
          splitFlag(true);
          setupConvertMocks();
          req.headers = { 'user-agent': userAgent };
          res.locals = { owner: '42', ...locals };
          const updateJobStatus = vi.fn().mockResolvedValue(undefined);
          (JobRepository as unknown as Mock).mockImplementation(function () {
            return { updateJobStatus };
          });
          vi.spyOn(console, 'info').mockImplementation(() => undefined);
          (runConversion as Mock).mockRejectedValue(
            new Error('Terminating worker thread')
          );

          await controller.convert(
            req as express.Request,
            res as express.Response
          );
          await new Promise((resolve) => setTimeout(resolve, 10));

          expect(updateJobStatus).toHaveBeenCalledWith(
            'page-abc',
            '42',
            'interrupted',
            NOTION_RESUMING_REASON
          );
        }
      );
    });

    it('emits upload_started so the Notion path enters the upload→download funnel', async () => {
      setupConvertMocks();

      await controller.convert(req as express.Request, res as express.Response);

      expect(track).toHaveBeenCalledWith(
        'upload_started',
        expect.objectContaining({
          userId: null,
          props: expect.objectContaining({ source: 'notion' }),
        })
      );
    });

    it('emits upload_started at funnel entry even when a free user is over the limit', async () => {
      setupConvertMocks();
      vi.spyOn(UsersRepository.prototype, 'getCardUsage').mockResolvedValue({
        cards_used: 200,
        month_started_at: new Date(),
        disposable_email: false,
      });

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(402);
      expect(track).toHaveBeenCalledWith(
        'upload_started',
        expect.objectContaining({
          props: expect.objectContaining({ source: 'notion' }),
        })
      );
    });

    it('returns restarted: true when re-converting a page whose job row is done', async () => {
      setupConvertMocks({ created: false, claimed: true, jobStatus: 'done' });

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(202);
      expect(res.json).toHaveBeenCalledWith({ jobId: 77, restarted: true });
    });

    it('returns 409 and dispatches no conversion when a duplicate is already in flight', async () => {
      setupConvertMocks({
        created: false,
        claimed: false,
        jobStatus: 'started',
      });

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({ reason: 'already_in_progress' });
      expect(runConversion).not.toHaveBeenCalled();
    });

    it('returns 402 when free user has hit the limit', async () => {
      setupConvertMocks({ withinLimit: false });

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(402);
      expect(res.json).toHaveBeenCalledWith({
        reason: 'free_plan_one_at_a_time',
        code: 'free_plan_one_at_a_time',
      });
    });

    it('logs and marks the job failed on an unexpected worker rejection so it never sticks in started', async () => {
      setupConvertMocks();
      res.locals = { owner: 'owner1', requestId: 'req-abc-123' };
      const updateJobStatus = vi.fn().mockResolvedValue(undefined);
      (JobRepository as unknown as Mock).mockImplementation(function () {
        return {
          updateJobStatus,
        };
      });
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const workerError = new Error('worker boom');
      (runConversion as Mock).mockRejectedValue(workerError);

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(202);

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[notion/convert] worker failed',
        expect.objectContaining({
          requestId: 'req-abc-123',
          jobId: 77,
          owner: 'owner1',
          error: expect.objectContaining({
            name: 'Error',
            message: workerError.message,
          }),
        })
      );
      expect(updateJobStatus).toHaveBeenCalledWith(
        'page-abc',
        'owner1',
        'failed',
        expect.any(String)
      );
      consoleErrorSpy.mockRestore();
    });

    it('tracks conversion_failed when an unexpected worker rejection marks the job failed', async () => {
      setupConvertMocks();
      res.locals = { owner: '42' };
      const updateJobStatus = vi
        .fn()
        .mockResolvedValue({ id: 77, status: 'failed' });
      (JobRepository as unknown as Mock).mockImplementation(function () {
        return {
          updateJobStatus,
        };
      });
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      (runConversion as Mock).mockRejectedValue(
        Object.assign(new Error('worker timed out'), {
          code: 'WORKER_TIMEOUT',
        })
      );

      await controller.convert(req as express.Request, res as express.Response);

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(track).toHaveBeenCalledWith('conversion_failed', {
        userId: 42,
        anonymousId: null,
        props: expect.objectContaining({
          source: 'notion',
          reason: 'worker_timeout',
        }),
      });
      consoleErrorSpy.mockRestore();
    });

    it('tracks no conversion_failed when the rejected job had already finished', async () => {
      setupConvertMocks();
      res.locals = { owner: '42' };
      const updateJobStatus = vi.fn().mockResolvedValue(undefined);
      (JobRepository as unknown as Mock).mockImplementation(function () {
        return {
          updateJobStatus,
        };
      });
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      (runConversion as Mock).mockRejectedValue(new Error('late boom'));

      await controller.convert(req as express.Request, res as express.Response);

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(updateJobStatus).toHaveBeenCalledWith(
        'page-abc',
        '42',
        'failed',
        expect.any(String)
      );
      expect(track).not.toHaveBeenCalledWith(
        'conversion_failed',
        expect.anything()
      );
      consoleErrorSpy.mockRestore();
    });

    async function drainInterruptedReason(): Promise<unknown> {
      const updateJobStatus = vi.fn().mockResolvedValue(undefined);
      (JobRepository as unknown as Mock).mockImplementation(function () {
        return {
          updateJobStatus,
        };
      });
      const consoleInfoSpy = vi
        .spyOn(console, 'info')
        .mockImplementation(() => undefined);
      (runConversion as Mock).mockRejectedValue(
        new Error('Terminating worker thread')
      );

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(202);
      await new Promise((resolve) => setTimeout(resolve, 10));
      consoleInfoSpy.mockRestore();
      expect(updateJobStatus).toHaveBeenCalledWith(
        'page-abc',
        'owner1',
        'interrupted',
        expect.any(String)
      );
      return updateJobStatus.mock.calls[0][3];
    }

    it('marks a page the pool drain interrupted to start again on its own', async () => {
      setupConvertMocks();

      expect(await drainInterruptedReason()).toBe(NOTION_RESUMING_REASON);
    });

    it.each([
      ['a chosen front field', { frontField: 'Term' }],
      ['a chosen back field', { backField: 'Definition' }],
      ['a rescue rule', { rescueRule: 'paragraphs' }],
    ])(
      'asks the user to start over when the drained request had %s, which the job row does not keep',
      async (_label, extra) => {
        setupConvertMocks();
        req.body = { ...req.body, ...extra };

        expect(await drainInterruptedReason()).toBe(WORKER_INTERRUPTED_REASON);
      }
    );

    it('marks the job failed and tracks the loss when the conversion process crashes', async () => {
      setupConvertMocks();
      res.locals = { owner: '42', requestId: 'req-crash-1' };
      const updateJobStatus = vi.fn().mockResolvedValue(undefined);
      (JobRepository as unknown as Mock).mockImplementation(function () {
        return {
          updateJobStatus,
        };
      });
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      (runConversion as Mock).mockRejectedValue(
        new ConversionChildCrashedError({
          exitCode: 137,
          signal: null,
          lastRssBytes: 2_000_000_000,
          reason: 'conversion_process_crashed',
        })
      );

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(202);

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(updateJobStatus).toHaveBeenCalledWith(
        'page-abc',
        '42',
        'failed',
        CONVERSION_PROCESS_CRASHED_REASON
      );
      expect(track).toHaveBeenCalledWith('conversion_failed', {
        userId: 42,
        anonymousId: null,
        props: expect.objectContaining({
          source: 'notion',
          reason: 'conversion_process_crashed',
        }),
      });
      consoleErrorSpy.mockRestore();
    });

    it('logs the request id and owner when the enqueue itself fails', async () => {
      setupConvertMocks();
      res.locals = { owner: 'owner1', requestId: 'req-enqueue-9' };
      (FindOrCreateJobUseCase as Mock).mockImplementation(function () {
        return {
          execute: vi.fn().mockRejectedValue(new Error('db down')),
        };
      });
      const consoleErrorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        '[notion/convert] enqueue failed',
        expect.objectContaining({
          requestId: 'req-enqueue-9',
          owner: 'owner1',
        })
      );
      consoleErrorSpy.mockRestore();
    });

    describe('log lines of a page whose id a Notion error names', () => {
      const notionErrorNaming = (id: string) =>
        new APIResponseError({
          code: APIErrorCode.ObjectNotFound,
          status: 404,
          message: `Could not find block with ID: ${id}.`,
          headers: {},
          rawBodyText: `{"object":"error","message":"Could not find block with ID: ${id}."}`,
          additional_data: undefined,
          request_id: 'notion-req-1',
        });
      const scrubbedNotionError = expect.objectContaining({
        name: 'APIResponseError',
        code: APIErrorCode.ObjectNotFound,
      });
      const ids = [
        ['dashed', '5d1f2a3b-4c5d-4e6f-8a7b-9c0d1e2f3a4b'],
        ['undashed', '5d1f2a3b4c5d4e6f8a7b9c0d1e2f3a4b'],
      ];

      let errorSpy: ReturnType<typeof vi.spyOn>;
      let infoSpy: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        res.locals = { owner: 'owner1', requestId: 'req-ids-1' };
      });

      afterEach(() => {
        errorSpy.mockRestore();
        infoSpy.mockRestore();
      });

      const logged = () =>
        inspect([errorSpy.mock.calls, infoSpy.mock.calls], { depth: null });

      it.each(ids)(
        'logs an enqueue that fails before the job row exists by request, without the %s page id',
        async (_label, id) => {
          setupConvertMocks();
          req.body = { ...req.body, id };
          (FindOrCreateJobUseCase as Mock).mockImplementation(function () {
            return {
              execute: vi.fn().mockRejectedValue(notionErrorNaming(id)),
            };
          });

          await controller.convert(
            req as express.Request,
            res as express.Response
          );

          expect(res.status).toHaveBeenCalledWith(500);
          expect(errorSpy.mock.calls).toEqual([
            [
              '[notion/convert] enqueue failed',
              {
                requestId: 'req-ids-1',
                jobId: null,
                owner: 'owner1',
                error: scrubbedNotionError,
              },
            ],
          ]);
          expect(logged()).not.toContain(id);
        }
      );

      it('names the job number when the enqueue fails after the job row exists', async () => {
        const id = ids[0][1];
        setupConvertMocks();
        req.body = { ...req.body, id };
        (CheckJobLimitUseCase as Mock).mockImplementation(function () {
          return {
            execute: vi.fn().mockRejectedValue(notionErrorNaming(id)),
          };
        });

        await controller.convert(
          req as express.Request,
          res as express.Response
        );

        expect(errorSpy.mock.calls).toEqual([
          [
            '[notion/convert] enqueue failed',
            {
              requestId: 'req-ids-1',
              jobId: 77,
              owner: 'owner1',
              error: scrubbedNotionError,
            },
          ],
        ]);
        expect(logged()).not.toContain(id);
      });

      it.each(ids)(
        'logs a worker that fails on a Notion error by job and request, without the %s page id',
        async (_label, id) => {
          setupConvertMocks();
          req.body = { ...req.body, id };
          (JobRepository as unknown as Mock).mockImplementation(function () {
            return { updateJobStatus: vi.fn().mockResolvedValue(undefined) };
          });
          (runConversion as Mock).mockRejectedValue(notionErrorNaming(id));

          await controller.convert(
            req as express.Request,
            res as express.Response
          );
          await new Promise((resolve) => setTimeout(resolve, 10));

          expect(errorSpy.mock.calls).toEqual([
            [
              '[notion/convert] worker failed',
              {
                requestId: 'req-ids-1',
                jobId: 77,
                owner: 'owner1',
                error: scrubbedNotionError,
              },
            ],
          ]);
          expect(logged()).not.toContain(id);
        }
      );

      it('logs a crashed conversion process by job and request, without the page id', async () => {
        const id = ids[0][1];
        setupConvertMocks();
        req.body = { ...req.body, id };
        (JobRepository as unknown as Mock).mockImplementation(function () {
          return { updateJobStatus: vi.fn().mockResolvedValue(undefined) };
        });
        (runConversion as Mock).mockRejectedValue(
          new ConversionChildCrashedError({
            exitCode: 137,
            signal: null,
            lastRssBytes: 2_000_000_000,
            reason: 'conversion_process_crashed',
          })
        );

        await controller.convert(
          req as express.Request,
          res as express.Response
        );
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(errorSpy.mock.calls).toEqual([
          [
            '[notion/convert] conversion process crashed',
            expect.objectContaining({
              requestId: 'req-ids-1',
              jobId: 77,
              owner: 'owner1',
            }),
          ],
        ]);
        expect(logged()).not.toContain(id);
      });

      it.each(ids)(
        'logs a duplicate conversion it turns down by job number, without the %s page id',
        async (_label, id) => {
          setupConvertMocks({
            created: false,
            claimed: false,
            jobStatus: 'started',
          });
          req.body = { ...req.body, id };

          await controller.convert(
            req as express.Request,
            res as express.Response
          );

          expect(res.status).toHaveBeenCalledWith(409);
          expect(infoSpy.mock.calls).toContainEqual([
            '[event] duplicate_conversion_rejected',
            { owner: 'owner1', jobId: 77 },
          ]);
          expect(logged()).not.toContain(id);
        }
      );

      it.each(ids)(
        'logs a free account turned away at the job limit by job number, without the %s page id',
        async (_label, id) => {
          setupConvertMocks({ withinLimit: false });
          req.body = { ...req.body, id };

          await controller.convert(
            req as express.Request,
            res as express.Response
          );

          expect(res.status).toHaveBeenCalledWith(402);
          expect(infoSpy.mock.calls).toContainEqual([
            '[event] paywall_shown',
            { owner: 'owner1', jobId: 77 },
          ]);
          expect(logged()).not.toContain(id);
        }
      );

      it.each(ids)(
        'logs a Notion search error that names a page by its %s id without the id',
        async (_label, id) => {
          service = {
            getNotionLinkInfo: vi.fn().mockResolvedValue({ isConnected: true }),
            search: vi.fn().mockRejectedValue(notionErrorNaming(id)),
          } as unknown as NotionService;
          controller = new NotionController(service);
          req = { body: { query: 'test' }, params: {}, query: {} };

          await controller.search(
            req as express.Request,
            res as express.Response
          );

          expect(res.status).toHaveBeenCalledWith(404);
          expect(errorSpy.mock.calls).toEqual([[scrubbedNotionError]]);
          expect(logged()).not.toContain(id);
        }
      );

      it('logs a worker the pool drain interrupted by job and request, without the page id', async () => {
        const id = ids[0][1];
        setupConvertMocks();
        req.body = { ...req.body, id };
        (JobRepository as unknown as Mock).mockImplementation(function () {
          return { updateJobStatus: vi.fn().mockResolvedValue(undefined) };
        });
        (runConversion as Mock).mockRejectedValue(
          new Error('Terminating worker thread')
        );

        await controller.convert(
          req as express.Request,
          res as express.Response
        );
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(infoSpy.mock.calls).toContainEqual([
          '[notion/convert] worker interrupted by pool drain',
          {
            requestId: 'req-ids-1',
            jobId: 77,
            owner: 'owner1',
            resumable: true,
          },
        ]);
        expect(logged()).not.toContain(id);
      });
    });

    it('returns 400 when id is missing', async () => {
      req = { body: {}, params: {}, query: {} };
      (service.getNotionAPI as Mock).mockResolvedValue(buildApi());

      await controller.convert(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(400);
    });
  });

  describe('search — Unauthorized', () => {
    it('returns structured JSON with notion_unauthorized code — no HTML in message', async () => {
      const unauthorizedError = new APIResponseError({
        code: APIErrorCode.Unauthorized,
        message: 'API token is invalid.',
        status: 401,
        rawBodyText: '',
        headers: {},
      } as any);
      service = {
        getNotionLinkInfo: vi.fn().mockResolvedValue({ isConnected: true }),
        search: vi.fn().mockRejectedValue(unauthorizedError),
        markTokenInvalid: vi.fn().mockResolvedValue(undefined),
        getNotionAuthorizationLink: vi
          .fn()
          .mockReturnValue('https://notion.so/oauth'),
        getClientId: vi.fn().mockReturnValue('client-abc'),
      } as any;
      controller = new NotionController(service);
      req = { body: { query: 'test' }, params: {}, query: {} };

      await controller.search(req as express.Request, res as express.Response);

      expect(res.status).toHaveBeenCalledWith(401);
      const body = (res.json as Mock).mock.calls[0]?.[0];
      expect(body.code).toBe('notion_unauthorized');
      expect(body.message).not.toMatch(/<a /);
      expect(body.message).not.toMatch(/href/);
    });

    it('invokes MarkNotionTokenInvalidUseCase when Notion returns Unauthorized on search', async () => {
      const unauthorizedError = new APIResponseError({
        code: APIErrorCode.Unauthorized,
        message: 'API token is invalid.',
        status: 401,
        rawBodyText: '',
        headers: {},
      } as any);
      const notionRepo = buildNotionRepo();
      const emailService = buildEmailService();
      service = {
        getNotionLinkInfo: vi.fn().mockResolvedValue({ isConnected: true }),
        search: vi.fn().mockRejectedValue(unauthorizedError),
        markTokenInvalid: vi.fn().mockResolvedValue(undefined),
        getNotionAuthorizationLink: vi
          .fn()
          .mockReturnValue('https://notion.so/oauth'),
        getClientId: vi.fn().mockReturnValue('client-abc'),
      } as any;
      controller = new NotionController(
        service,
        notionRepo,
        buildUsersRepo(),
        emailService
      );
      req = { body: { query: 'test' }, params: {}, query: {} };
      res = { ...res, locals: { owner: 42 } } as any;

      await controller.search(req as express.Request, res as express.Response);

      expect(notionRepo.markTokenInvalid).toHaveBeenCalledWith(42);
    });
  });

  describe('search — empty query', () => {
    it('treats a null query as empty and searches without throwing', async () => {
      const searchResult = { results: [] };
      service = {
        getNotionLinkInfo: vi.fn().mockResolvedValue({ isConnected: true }),
        search: vi.fn().mockResolvedValue(searchResult),
      } as any;
      controller = new NotionController(service);
      req = { body: { query: null }, params: {}, query: {} };

      await controller.search(req as express.Request, res as express.Response);

      expect(service.search).toHaveBeenCalledWith('', 'owner1');
      expect(res.json).toHaveBeenCalledWith(searchResult);
      expect(res.status).not.toHaveBeenCalledWith(500);
    });

    it('treats an absent query as empty and searches without throwing', async () => {
      const searchResult = { results: [] };
      service = {
        getNotionLinkInfo: vi.fn().mockResolvedValue({ isConnected: true }),
        search: vi.fn().mockResolvedValue(searchResult),
      } as any;
      controller = new NotionController(service);
      req = { body: {}, params: {}, query: {} };

      await controller.search(req as express.Request, res as express.Response);

      expect(service.search).toHaveBeenCalledWith('', 'owner1');
      expect(res.json).toHaveBeenCalledWith(searchResult);
      expect(res.status).not.toHaveBeenCalledWith(500);
    });
  });

  describe('searchTopLevelPages — Unauthorized', () => {
    it('returns structured JSON with notion_unauthorized code — no HTML in message', async () => {
      const unauthorizedError = new APIResponseError({
        code: APIErrorCode.Unauthorized,
        message: 'API token is invalid.',
        status: 401,
        rawBodyText: '',
        headers: {},
      } as any);
      service = {
        getNotionLinkInfo: vi.fn().mockResolvedValue({ isConnected: true }),
        searchTopLevelPages: vi.fn().mockRejectedValue(unauthorizedError),
        markTokenInvalid: vi.fn().mockResolvedValue(undefined),
        getNotionAuthorizationLink: vi
          .fn()
          .mockReturnValue('https://notion.so/oauth'),
        getClientId: vi.fn().mockReturnValue('client-abc'),
      } as any;
      controller = new NotionController(service);
      req = { body: { query: 'test' }, params: {}, query: {} };

      await controller.searchTopLevelPages(
        req as express.Request,
        res as express.Response
      );

      expect(res.status).toHaveBeenCalledWith(401);
      const body = (res.json as Mock).mock.calls[0]?.[0];
      expect(body.code).toBe('notion_unauthorized');
      expect(body.message).not.toMatch(/<a /);
      expect(body.message).not.toMatch(/href/);
    });

    it('invokes MarkNotionTokenInvalidUseCase when Notion returns Unauthorized on searchTopLevelPages', async () => {
      const unauthorizedError = new APIResponseError({
        code: APIErrorCode.Unauthorized,
        message: 'API token is invalid.',
        status: 401,
        rawBodyText: '',
        headers: {},
      } as any);
      const notionRepo = buildNotionRepo();
      const emailService = buildEmailService();
      service = {
        getNotionLinkInfo: vi.fn().mockResolvedValue({ isConnected: true }),
        searchTopLevelPages: vi.fn().mockRejectedValue(unauthorizedError),
        markTokenInvalid: vi.fn().mockResolvedValue(undefined),
        getNotionAuthorizationLink: vi
          .fn()
          .mockReturnValue('https://notion.so/oauth'),
        getClientId: vi.fn().mockReturnValue('client-abc'),
      } as any;
      controller = new NotionController(
        service,
        notionRepo,
        buildUsersRepo(),
        emailService
      );
      req = { body: { query: 'test' }, params: {}, query: {} };
      res = { ...res, locals: { owner: 42 } } as any;

      await controller.searchTopLevelPages(
        req as express.Request,
        res as express.Response
      );

      expect(notionRepo.markTokenInvalid).toHaveBeenCalledWith(42);
    });
  });

  describe('getNotionLink', () => {
    it('returns the OAuth link with isConnected=false when the caller is anonymous', async () => {
      service = {
        getClientId: vi.fn().mockReturnValue('client-abc'),
        getNotionLinkInfo: vi.fn().mockResolvedValue({
          link: 'https://api.notion.com/v1/oauth/authorize?client_id=client-abc',
          isConnected: false,
          workspace: null,
        }),
      } as any;
      controller = new NotionController(service);
      res = {
        status: vi.fn().mockReturnThis(),
        send: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        locals: {},
      } as any;

      await controller.getNotionLink(
        req as express.Request,
        res as express.Response
      );

      expect(service.getNotionLinkInfo).toHaveBeenCalledWith(undefined);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({
          link: 'https://api.notion.com/v1/oauth/authorize?client_id=client-abc',
          isConnected: false,
        })
      );
    });

    it('returns isConnected=true with workspace when the caller has a Notion token', async () => {
      service = {
        getClientId: vi.fn().mockReturnValue('client-abc'),
        getNotionLinkInfo: vi.fn().mockResolvedValue({
          link: 'https://api.notion.com/v1/oauth/authorize?client_id=client-abc',
          isConnected: true,
          workspace: 'Pristine Shrestha’s Notion',
        }),
      } as any;
      controller = new NotionController(service);

      await controller.getNotionLink(
        req as express.Request,
        res as express.Response
      );

      expect(service.getNotionLinkInfo).toHaveBeenCalledWith('owner1');
      expect(res.send).toHaveBeenCalledWith(
        expect.objectContaining({
          isConnected: true,
          workspace: 'Pristine Shrestha’s Notion',
        })
      );
    });

    it('returns 400 when the client ID is not configured', async () => {
      service = {
        getClientId: vi.fn().mockReturnValue(undefined),
        getNotionLinkInfo: vi.fn(),
      } as any;
      controller = new NotionController(service);

      await controller.getNotionLink(
        req as express.Request,
        res as express.Response
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(service.getNotionLinkInfo).not.toHaveBeenCalled();
    });

    it('returns 401 for an anonymous caller when query.client is native', async () => {
      service = {
        getClientId: vi.fn().mockReturnValue('client-abc'),
        getNotionLinkInfo: vi.fn(),
      } as any;
      controller = new NotionController(service);
      req = { params: {}, query: { client: 'native' } };
      res = {
        status: vi.fn().mockReturnThis(),
        send: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        locals: {},
      } as any;

      await controller.getNotionLink(
        req as express.Request,
        res as express.Response
      );

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith({
        code: 'auth_required_for_native',
        message: 'Authentication required for native app OAuth flow.',
      });
      expect(service.getNotionLinkInfo).not.toHaveBeenCalled();
    });

    it('does not pass options for a web caller (no client query)', async () => {
      service = {
        getClientId: vi.fn().mockReturnValue('client-abc'),
        getNotionLinkInfo: vi.fn().mockResolvedValue({
          link: 'https://api.notion.com/v1/oauth/authorize?client_id=client-abc',
          isConnected: false,
          workspace: null,
        }),
      } as any;
      controller = new NotionController(service);
      req = { params: {}, query: {} };

      await controller.getNotionLink(
        req as express.Request,
        res as express.Response
      );

      expect(service.getNotionLinkInfo).toHaveBeenCalledWith('owner1');
      const sent = (res.send as Mock).mock.calls[0]?.[0];
      expect(new URL(sent.link).searchParams.has('state')).toBe(false);
    });
  });

  describe('connect', () => {
    function buildConnectService() {
      return {
        connectToNotion: vi.fn().mockResolvedValue(undefined),
      } as any;
    }

    it('rejects a bare native state with no owner', async () => {
      process.env.SECRET = 'controller-secret';
      service = buildConnectService();
      controller = new NotionController(service);
      req = { query: { code: 'auth-code', state: 'native' } };
      res = {
        redirect: vi.fn().mockReturnThis(),
        clearCookie: vi.fn().mockReturnThis(),
        locals: { owner: 99 },
      } as any;

      await controller.connect(req as express.Request, res as express.Response);

      expect(service.connectToNotion).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith(
        'twoanki://x-callback-url/notion-connected?error=invalid_state'
      );
    });

    it('restarts a web connect with no state through the start path', async () => {
      service = buildConnectService();
      controller = new NotionController(service);
      req = { query: { code: 'auth-code' } };
      res = {
        redirect: vi.fn().mockReturnThis(),
        clearCookie: vi.fn().mockReturnThis(),
        locals: { owner: 42 },
      } as any;

      await controller.connect(req as express.Request, res as express.Response);

      expect(service.connectToNotion).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith('/api/notion/connect/init');
    });

    it('sends a signed-out browser to sign in and never calls connectToNotion', async () => {
      service = buildConnectService();
      controller = new NotionController(service);
      req = { query: { code: 'auth-code' } };
      res = {
        redirect: vi.fn().mockReturnThis(),
        clearCookie: vi.fn().mockReturnThis(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn().mockReturnThis(),
        locals: {},
      } as any;

      await controller.connect(req as express.Request, res as express.Response);

      expect(service.connectToNotion).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith('/login?redirect=%2Fnotion');
      expect(res.status).not.toHaveBeenCalled();
    });

    const CONNECT_CLIENT_SECRET = ['connect', 'client', 'secret'].join('-');

    const rawTokenExchangeFailure = () => {
      const config = {
        url: 'https://api.notion.com/v1/oauth/token',
        auth: { username: 'client-id', password: CONNECT_CLIENT_SECRET },
        headers: new AxiosHeaders({ 'Content-Type': 'application/json' }),
      };
      const request = { _header: `Authorization: ${CONNECT_CLIENT_SECRET}` };
      return new AxiosError(
        'Request failed with status code 400',
        'ERR_BAD_REQUEST',
        config,
        request,
        {
          status: 400,
          statusText: '',
          headers: {},
          config,
          request,
          data: { error: 'invalid_grant' },
        }
      );
    };

    it.each([
      {
        flow: 'web',
        state: () => 'connect:nonce-1',
        redirect: '/notion',
      },
    ])(
      'logs a failed $flow connect without the client secret',
      async ({ state, redirect }) => {
        process.env.SECRET = 'controller-secret';
        service = {
          connectToNotion: vi.fn().mockRejectedValue(rawTokenExchangeFailure()),
        } as any;
        controller = new NotionController(service);
        req = {
          query: { code: 'auth-code', state: state() },
          cookies: { notion_connect_state: 'nonce-1' },
        } as any;
        res = {
          redirect: vi.fn().mockReturnThis(),
          clearCookie: vi.fn().mockReturnThis(),
          locals: { owner: 42 },
        } as any;
        const errorLog = vi
          .spyOn(console, 'error')
          .mockImplementation(() => undefined);

        await controller.connect(
          req as express.Request,
          res as express.Response
        );

        const printed = inspect(errorLog.mock.calls, { depth: null });
        errorLog.mockRestore();
        expect(printed).not.toContain(CONNECT_CLIENT_SECRET);
        expect(printed).toContain('invalid_grant');
        expect(res.redirect).toHaveBeenCalledWith(redirect);
      }
    );

    it('preserves the login: branch and does not call connectToNotion', async () => {
      service = buildConnectService();
      controller = new NotionController(service);
      req = {
        query: { code: 'auth-code', state: 'login:nonce-1' },
        cookies: { notion_login_state: 'nonce-1' },
      } as any;
      res = {
        redirect: vi.fn().mockReturnThis(),
        clearCookie: vi.fn().mockReturnThis(),
        locals: { owner: 42 },
      } as any;

      await controller.connect(req as express.Request, res as express.Response);

      expect(service.connectToNotion).not.toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledWith(
        '/api/users/auth/notion?code=auth-code&state=login%3Anonce-1'
      );
    });

    it('leaves the login state cookie for the sign-in callback to check', async () => {
      service = buildConnectService();
      controller = new NotionController(service);
      req = {
        query: { code: 'auth-code', state: 'login:nonce-1' },
        cookies: { notion_login_state: 'nonce-1' },
      } as any;
      res = {
        redirect: vi.fn().mockReturnThis(),
        clearCookie: vi.fn().mockReturnThis(),
        locals: {},
      } as any;

      await controller.connect(req as express.Request, res as express.Response);

      expect(res.clearCookie).not.toHaveBeenCalled();
    });
  });
});
