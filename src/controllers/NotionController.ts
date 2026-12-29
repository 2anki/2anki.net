import { Request, Response } from 'express';

import { runConversion } from '../lib/conversionPool';
import type { ConversionWorkerRequest } from '../lib/conversionRequestTypes';
import {
  isConversionChildCrashedError,
  isWorkerTerminationError,
  NOTION_RESUMING_REASON,
  WORKER_INTERRUPTED_REASON,
} from '../lib/workerTermination';
import { isResumableNotionRequest } from '../usecases/jobs/ResumeInterruptedNotionJobsUseCase';
import {
  CONVERSION_PROCESS_CRASHED_REASON,
  jobFailureReasonCode,
  jobFailureReasonFromError,
} from '../usecases/jobs/jobFailureReason';
import {
  InProgressJobError,
  JobLimitError,
} from '../lib/storage/jobs/helpers/errors';
import JobRepository from '../data_layer/JobRepository';
import { FindOrCreateJobUseCase } from '../usecases/jobs/FindOrCreateJobUseCase';
import { ClaimJobForRestartUseCase } from '../usecases/jobs/ClaimJobForRestartUseCase';
import { CheckJobLimitUseCase } from '../usecases/jobs/CheckJobLimitUseCase';
import { CheckRoomForNewJobUseCase } from '../usecases/jobs/CheckRoomForNewJobUseCase';
import { CancelJobUseCase } from '../usecases/jobs/CancelJobUseCase';
import { trackJobOutcome } from '../usecases/jobs/jobOutcomes';
import CardOption from '../lib/parser/Settings';
import BlockHandler from '../services/NotionService/BlockHandler/BlockHandler';
import CustomExporter from '../lib/parser/exporters/CustomExporter';
import {
  BlockObjectResponse,
  PageObjectResponse,
} from '@notionhq/client/build/src/api-endpoints';
import Workspace from '../lib/parser/WorkSpace';
import { blockToStaticMarkup } from '../services/NotionService/helpers/blockToStaticMarkup';
import { toPreviewBlock } from './helpers/toPreviewBlock';
import {
  APIErrorCode,
  APIResponseError,
  isFullBlock,
  isFullPage,
} from '@notionhq/client';
import { getNotionObjectTitle } from 'get-notion-object-title';
import NotionService from '../services/NotionService';
import {
  NOTION_WEB_CONNECT_START_PATH,
  type NotionLinkInfo,
} from '../services/NotionService/NotionService';
import { summarizeOutboundError } from '../services/observability/summarizeOutboundError';
import {
  isNativeOAuthState,
  nativeOAuthStateSecret,
} from '../services/NotionService/nativeOAuthState';
import { isNativeConnectChallenge } from '../services/NotionService/nativeConnect';
import type { NativeNotionConnect } from '../usecases/notion/createNativeNotionConnect';
import {
  NOTION_CONNECT_STATE_COOKIE,
  clearOAuthState,
  isNotionLoginState,
  notionConnectNonce,
  startOAuthSignIn,
  takeOAuthState,
} from '../lib/auth/oauthState';
import { getDatabase } from '../data_layer';
import { getNotionId } from '../services/NotionService/getNotionId';
import { getOwner } from '../lib/User/getOwner';
import sendErrorResponse from '../lib/sendErrorResponse';
import { errorWithoutObjectIds } from '../lib/log/errorWithoutObjectIds';
import { toNotionUploadError } from '../lib/notion/toNotionUploadError';
import { isPaying } from '../lib/isPaying';
import { cardAllowanceFor } from '../lib/limits';
import { startOfNextMonthUtc } from '../lib/User/startOfMonthUtc';
import ParserRules from '../lib/parser/ParserRules';
import { GetDatabasePreviewUseCase } from '../usecases/notion/GetDatabasePreviewUseCase';
import {
  MarkNotionTokenInvalidUseCase,
  type NotionTokenInvalidSource,
} from '../usecases/notion/MarkNotionTokenInvalidUseCase';
import { INotionRepository } from '../data_layer/NotionRespository';
import { IEmailService } from '../services/EmailService/EmailService';
import UsersRepository from '../data_layer/UsersRepository';
import { track } from '../services/events/track';
import { analyticsAnonId } from '../lib/http/consentRegion';
import { parseFirstTouch } from './helpers/parseFirstTouch';
import { classifyDevice } from '../lib/analytics/classifyDevice';
import { isStructureRescueRule } from '../types/RescueCandidate';
import { userAgentClass } from '../lib/http/userAgentClass';
import { signedInWallArmFor } from '../lib/upload/signedInWallArm';

const DEFAULT_PREVIEW_PAGE_SIZE = 15;
const MAX_PREVIEW_PAGE_SIZE = 50;
const NATIVE_NOTION_RETURN_URL = 'twoanki://x-callback-url/notion-connected';

function conversionSourceFromType(type?: string): 'notion' | 'google_drive' {
  return type === 'google_drive' ? 'google_drive' : 'notion';
}

function funnelUserId(owner: string): number | null {
  return Number.isFinite(Number(owner)) ? Number(owner) : null;
}

function clampPageSize(input: unknown): number {
  const raw = typeof input === 'string' ? input : '';
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_PREVIEW_PAGE_SIZE;
  }
  return Math.min(parsed, MAX_PREVIEW_PAGE_SIZE);
}

type NotionAPI = Awaited<ReturnType<NotionService['getNotionAPI']>>;

async function lookupPageMeta(
  api: NotionAPI,
  id: string
): Promise<{ pageTitle: string; pageUrl: string | null } | null> {
  try {
    const page = await api.getPage(id);
    if (!page || !isFullPage(page as PageObjectResponse)) return null;
    const full = page as PageObjectResponse;
    return {
      pageTitle: getNotionObjectTitle(full, { emoji: true }),
      pageUrl: full.url ?? null,
    };
  } catch (err) {
    if (
      err instanceof APIResponseError &&
      err.code === APIErrorCode.ValidationError
    ) {
      return null;
    }
    throw err;
  }
}

class NotionController {
  constructor(
    private readonly service: NotionService,
    private readonly notionRepo?: INotionRepository,
    private readonly usersRepo?: UsersRepository,
    private readonly emailService?: IEmailService,
    private readonly nativeConnect?: NativeNotionConnect
  ) {}

  private markTokenInvalid(
    owner: number,
    source: NotionTokenInvalidSource
  ): void {
    if (
      this.notionRepo != null &&
      this.usersRepo != null &&
      this.emailService != null
    ) {
      void new MarkNotionTokenInvalidUseCase(
        this.notionRepo,
        this.usersRepo,
        this.emailService
      )
        .execute(owner, source)
        .catch((error) =>
          console.error('[notion] could not flag the dead token', error)
        );
    } else {
      void this.service
        .markTokenInvalid(owner)
        .catch((error) =>
          console.error('[notion] could not flag the dead token', error)
        );
    }
  }

  // Notion said the token is dead: flag it so the site shows Connect Notion
  // instead of failing the same way on every page, then answer the
  // reconnect error.
  private sendNotionError(
    error: unknown,
    res: Response,
    source: NotionTokenInvalidSource
  ) {
    if (
      error instanceof APIResponseError &&
      error.code === APIErrorCode.Unauthorized
    ) {
      this.markTokenInvalid(res.locals.owner, source);
    }
    return sendErrorResponse(error, res);
  }

  startConnect(_req: Request, res: Response) {
    const url = startOAuthSignIn(res, NOTION_CONNECT_STATE_COOKIE, (nonce) =>
      this.service.webConnectAuthorizationLink(nonce)
    );
    return res.redirect(url ?? '/notion');
  }

  async connect(req: Request, res: Response) {
    const { code, state } = req.query;
    if (!code) {
      clearOAuthState(res, NOTION_CONNECT_STATE_COOKIE);
      if (typeof state === 'string' && isNativeOAuthState(state)) {
        return res.redirect(`${NATIVE_NOTION_RETURN_URL}?error=access_denied`);
      }
      return res.redirect('/notion');
    }

    if (isNotionLoginState(state)) {
      const signIn = new URLSearchParams({ code: code as string, state });
      return res.redirect(`/api/users/auth/notion?${signIn.toString()}`);
    }
    const stateStr = state as string | undefined;

    const authorizationCode = code as string;
    if (typeof stateStr === 'string' && isNativeOAuthState(stateStr)) {
      return this.receiveNativeGrant(authorizationCode, stateStr, res);
    }

    const cookies = req.cookies as Record<string, unknown> | undefined;
    const hadStateCookie = cookies?.[NOTION_CONNECT_STATE_COOKIE] != null;
    const stateMatches = takeOAuthState(
      req,
      res,
      NOTION_CONNECT_STATE_COOKIE,
      notionConnectNonce(state)
    );

    const owner = res.locals.owner;
    if (owner == null) {
      return res.redirect(`/login?redirect=${encodeURIComponent('/notion')}`);
    }

    if (!stateMatches && (stateStr == null || stateStr === '')) {
      console.warn('[notion] web connect restarted: no state', {
        owner,
        hadStateCookie,
      });
      return res.redirect(NOTION_WEB_CONNECT_START_PATH);
    }

    if (!stateMatches) {
      console.warn('[notion] web connect refused: state mismatch', {
        owner,
        hadStateCookie,
        hadConnectPrefix: notionConnectNonce(state) != null,
      });
      return res.redirect('/notion');
    }

    try {
      await this.service.connectToNotion(authorizationCode, owner);
      return res.redirect('/notion');
    } catch (err) {
      console.error('Connect to Notion failed', summarizeOutboundError(err));
      return res.redirect('/notion');
    }
  }

  // The browser that lands here may be signed in as anyone, or as nobody, so
  // nothing is read from its session and nothing is saved to an account. The
  // grant waits on the attempt until the app that started it completes.
  private async receiveNativeGrant(
    authorizationCode: string,
    state: string,
    res: Response
  ) {
    const received =
      this.nativeConnect == null
        ? ({ outcome: 'invalid_state' } as const)
        : await this.nativeConnect.receiveGrant.execute(
            nativeOAuthStateSecret(state),
            authorizationCode
          );
    if (received.outcome === 'handoff') {
      console.info('[notion] native connect awaiting completion', {
        owner: received.owner,
      });
      const handoff = new URLSearchParams({ handoff: received.handoff });
      return res.redirect(`${NATIVE_NOTION_RETURN_URL}?${handoff.toString()}`);
    }
    if (received.outcome === 'connect_failed') {
      return res.redirect(`${NATIVE_NOTION_RETURN_URL}?error=connect_failed`);
    }
    console.warn('[notion] native connect refused: invalid state');
    return res.redirect(`${NATIVE_NOTION_RETURN_URL}?error=invalid_state`);
  }

  private async nativeConnectLink(
    owner: number,
    challenge: unknown
  ): Promise<string> {
    if (this.nativeConnect == null || !isNativeConnectChallenge(challenge)) {
      return this.service.webNotionPageLink();
    }
    const stateSecret = await this.nativeConnect.start.execute(
      owner,
      challenge
    );
    console.info('[notion] native connect started', { owner });
    return (
      this.service.nativeConnectAuthorizationLink(stateSecret) ??
      this.service.webNotionPageLink()
    );
  }

  async completeNativeConnect(req: Request, res: Response) {
    const owner = res.locals.owner;
    const body = (req.body ?? {}) as { handoff?: unknown; verifier?: unknown };
    const completion =
      this.nativeConnect == null
        ? ({ saved: false, reason: 'unknown_handoff' } as const)
        : await this.nativeConnect.complete.execute(
            owner,
            body.handoff,
            body.verifier
          );
    if (!completion.saved) {
      console.warn('[notion] native connect completion refused', {
        owner,
        reason: completion.reason,
      });
      return res.status(400).json({
        code: 'invalid_handoff',
        message: 'This Notion connection could not be completed. Start again.',
      });
    }
    console.info('[notion] native connect completed', { owner });
    const { isConnected, workspace } =
      await this.service.getNotionLinkInfo(owner);
    return res.status(200).json({ isConnected, workspace });
  }

  async search(req: Request, res: Response) {
    try {
      const linkInfo = await this.service.getNotionLinkInfo(res.locals.owner);
      if (!linkInfo.isConnected) {
        return res.status(401).json({
          code: 'notion_unauthorized',
          message: 'Notion is not connected.',
        });
      }

      const query = (req.body.query ?? '').toString();
      const result = await this.service.search(query, getOwner(res));
      res.json(result);
    } catch (err) {
      if (
        err instanceof APIResponseError &&
        err.code === APIErrorCode.Unauthorized
      ) {
        this.markTokenInvalid(res.locals.owner, 'search');
        return res.status(401).json({
          code: 'notion_unauthorized',
          message: 'API token is invalid.',
        });
      }
      sendErrorResponse(err, res);
    }
  }

  async searchTopLevelPages(req: Request, res: Response) {
    try {
      const linkInfo = await this.service.getNotionLinkInfo(res.locals.owner);
      if (!linkInfo.isConnected) {
        return res.status(401).json({
          code: 'notion_unauthorized',
          message: 'Notion is not connected.',
        });
      }

      const query = typeof req.body?.query === 'string' ? req.body.query : '';
      const result = await this.service.searchTopLevelPages(
        query,
        getOwner(res)
      );
      res.json(result);
    } catch (err) {
      if (
        err instanceof APIResponseError &&
        err.code === APIErrorCode.Unauthorized
      ) {
        this.markTokenInvalid(res.locals.owner, 'search');
        return res.status(401).json({
          code: 'notion_unauthorized',
          message: 'API token is invalid.',
        });
      }
      sendErrorResponse(err, res);
    }
  }

  async getNotionLink(req: Request, res: Response) {
    console.debug('/get-notion-link');
    const clientId = this.service.getClientId();

    if (!clientId) {
      return res.status(400).send();
    }

    if (req.query.client === 'native') {
      if (res.locals.owner == null) {
        return res.status(401).json({
          code: 'auth_required_for_native',
          message: 'Authentication required for native app OAuth flow.',
        });
      }
      const { isConnected, workspace } = await this.service.getNotionLinkInfo(
        res.locals.owner
      );
      const nativeLinkInfo: NotionLinkInfo = {
        link: await this.nativeConnectLink(
          res.locals.owner,
          req.query.challenge
        ),
        isConnected,
        workspace,
      };
      return res.status(200).send(nativeLinkInfo);
    }

    const linkInfo = await this.service.getNotionLinkInfo(res.locals.owner);
    return res.status(200).send(linkInfo);
  }

  async convert(req: Request, res: Response) {
    // Auth check: throws when the owner has no Notion token, preserving the
    // pre-refactor 500 response shape. The worker re-fetches the token itself.
    await this.service.getNotionAPI(res.locals.owner);
    const { id, title, type, frontField, backField, rescueRule } = req.body;

    if (!id) {
      return res.status(400).send({ error: 'id is required' });
    }

    const paying = isPaying(res.locals);
    const runsJobsInParallel = paying || res.locals.ankify_access === true;
    const owner = res.locals.owner as string;
    const database = getDatabase();

    const cookies = req.cookies as Record<string, unknown> | undefined;
    const cookieAnonId = cookies?.anon_id;
    const anonId = analyticsAnonId(
      req,
      typeof cookieAnonId === 'string' ? cookieAnonId : null
    );
    track('upload_started', {
      userId: funnelUserId(owner),
      anonymousId: anonId,
      props: {
        source: conversionSourceFromType(type),
        device: classifyDevice(req.headers?.['user-agent']),
        signup_origin: parseFirstTouch(cookies?.first_touch).signupOrigin,
      },
    });

    const safeString = (v: unknown): string | undefined =>
      typeof v === 'string' && v.length > 0 ? v : undefined;

    let jobRowId: number | null = null;
    try {
      if (!paying) {
        const usersRepository = new UsersRepository(database);
        const {
          used: cards_used,
          limit,
          remaining,
        } = cardAllowanceFor(await usersRepository.getCardUsage(owner));
        if (remaining <= 0) {
          track('conversion_failed', {
            userId: funnelUserId(owner),
            anonymousId: safeString(anonId) ?? null,
            props: {
              source: conversionSourceFromType(type),
              signup_origin: parseFirstTouch(cookies?.first_touch).signupOrigin,
              reason: 'monthly_limit',
              cards_used,
              limit,
            },
          });
          return res.status(402).json({
            reason: 'monthly_limit',
            code: 'monthly_limit',
            cards_used,
            limit,
            reset_on: startOfNextMonthUtc(new Date()).toISOString(),
          });
        }
      }

      const jobRepository = new JobRepository(database);

      await this.refuseWithoutRoom(
        jobRepository,
        id,
        owner,
        runsJobsInParallel
      );

      const findOrCreate = new FindOrCreateJobUseCase(jobRepository);
      const { job, created } = await findOrCreate.execute({
        id,
        owner,
        title: title ?? 'Untitled',
        type: type || 'conversion',
      });
      jobRowId = job.id;

      const restarted = JobRepository.TERMINAL_STATUSES.includes(job.status);

      if (!created) {
        await this.claimExistingJob(jobRepository, id, owner, job.id);
      }

      await this.enforceJobLimit(
        jobRepository,
        id,
        owner,
        runsJobsInParallel,
        job.id
      );

      const correlation = {
        requestId: safeString(res.locals.requestId),
        jobId: job.id,
        owner,
      };

      // The native app queues its Notion conversions through this route too
      // and stays outside the signed-in wall split, so only a browser's job
      // takes an arm.
      const wallSplitArm =
        paying || userAgentClass(req.headers?.['user-agent']) !== 'browser'
          ? 'off'
          : await signedInWallArmFor(owner);

      const conversionRequest: ConversionWorkerRequest = {
        id,
        type,
        owner,
        isPaying: paying,
        title: title ?? 'Untitled',
        jobDbId: job.id,
        frontField: safeString(frontField),
        backField: safeString(backField),
        rescueRule: isStructureRescueRule(rescueRule) ? rescueRule : undefined,
        anonId: safeString(anonId),
        signupOrigin: parseFirstTouch(cookies?.first_touch).signupOrigin,
        requestId: safeString(res.locals.requestId),
        ...(wallSplitArm === 'off' ? {} : { wallSplitArm }),
        ...(req.body.source === 'app' ? { client: 'app' as const } : {}),
      };
      const conversion = runConversion(conversionRequest);
      const outcome = conversion.catch(async (err: unknown) => {
        if (isWorkerTerminationError(err)) {
          const resumable = isResumableNotionRequest(conversionRequest);
          console.info('[notion/convert] worker interrupted by pool drain', {
            ...correlation,
            resumable,
          });
          await jobRepository.updateJobStatus(
            id,
            owner,
            'interrupted',
            resumable ? NOTION_RESUMING_REASON : WORKER_INTERRUPTED_REASON
          );
          return;
        }
        if (isConversionChildCrashedError(err)) {
          // A worker-thread crash used to leave this job stuck in 'started'
          // with no rejection. The child process now rejects, so mark the job
          // failed with a user-facing reason and record the funnel loss.
          console.error('[notion/convert] conversion process crashed', {
            ...correlation,
            error: errorWithoutObjectIds(err),
          });
          await jobRepository.updateJobStatus(
            id,
            owner,
            'failed',
            CONVERSION_PROCESS_CRASHED_REASON
          );
          track('conversion_failed', {
            userId: funnelUserId(owner),
            anonymousId: safeString(anonId) ?? null,
            props: {
              source: conversionSourceFromType(type),
              signup_origin: parseFirstTouch(cookies?.first_touch).signupOrigin,
              reason: 'conversion_process_crashed',
            },
          });
          return;
        }
        // Any other rejection is an unexpected failure the child did not handle
        // itself (performConversion marks its own conversion errors failed). Mark
        // the job failed so it never sticks in 'started'; the done-guard in
        // updateJobStatus keeps this from overwriting a job that already finished.
        console.error('[notion/convert] worker failed', {
          ...correlation,
          error: errorWithoutObjectIds(err),
        });
        const failedJob = await jobRepository.updateJobStatus(
          id,
          owner,
          'failed',
          jobFailureReasonFromError(err, id)
        );
        if (failedJob == null) {
          return;
        }
        track('conversion_failed', {
          userId: funnelUserId(owner),
          anonymousId: safeString(anonId) ?? null,
          props: {
            source: conversionSourceFromType(type),
            signup_origin: parseFirstTouch(cookies?.first_touch).signupOrigin,
            reason: jobFailureReasonCode(err),
          },
        });
      });
      trackJobOutcome(outcome);

      return res.status(202).json({ jobId: job.id, restarted });
    } catch (err) {
      if (err instanceof InProgressJobError) {
        return res.status(409).json({ reason: 'already_in_progress' });
      }
      if (err instanceof JobLimitError) {
        return res.status(402).json({
          reason: 'free_plan_one_at_a_time',
          code: 'free_plan_one_at_a_time',
        });
      }
      console.error('[notion/convert] enqueue failed', {
        requestId: safeString(res.locals.requestId),
        jobId: jobRowId,
        owner,
        error: errorWithoutObjectIds(err),
      });
      return res.status(500).json({ error: 'conversion failed' });
    }
  }

  private async claimExistingJob(
    jobRepository: JobRepository,
    objectId: string,
    owner: string,
    jobId: number
  ): Promise<void> {
    const claimJob = new ClaimJobForRestartUseCase(jobRepository);
    const claimed = await claimJob.execute({ id: objectId, owner });
    if (!claimed) {
      console.info('[event] duplicate_conversion_rejected', {
        owner,
        jobId,
      });
      throw new InProgressJobError(objectId);
    }
  }

  private async refuseWithoutRoom(
    jobRepository: JobRepository,
    id: string,
    owner: string,
    runsJobsInParallel: boolean
  ): Promise<void> {
    if (runsJobsInParallel) {
      return;
    }
    const checkRoom = new CheckRoomForNewJobUseCase(jobRepository);
    const hasRoom = await checkRoom.execute({
      owner,
      objectId: id,
      maxJobs: 1,
    });
    if (!hasRoom) {
      console.info('[event] paywall_shown', { owner, jobId: null });
      throw new JobLimitError(owner);
    }
  }

  private async enforceJobLimit(
    jobRepository: JobRepository,
    id: string,
    owner: string,
    runsJobsInParallel: boolean,
    jobId: number
  ): Promise<void> {
    const checkLimit = new CheckJobLimitUseCase(jobRepository);
    const maxJobs = runsJobsInParallel ? Infinity : 1;
    const withinLimit = await checkLimit.execute({ owner, maxJobs });
    if (!withinLimit) {
      const cancelJob = new CancelJobUseCase(jobRepository);
      await cancelJob.execute({
        id,
        owner,
        reason: 'Free plan — one conversion at a time',
      });
      console.info('[event] paywall_shown', { owner, jobId });
      throw new JobLimitError(owner);
    }
  }

  async getPage(req: Request, res: Response) {
    const { id } = req.params;
    if (!id) {
      return res.status(400).send();
    }
    const api = await this.service.getNotionAPI(res.locals.owner);
    const page = await api.getPage(id.replace(/-/g, ''));
    return res.json(page);
  }

  async getBlocks(req: Request, res: Response) {
    const api = await this.service.getNotionAPI(res.locals.owner);
    console.info('[NO_CACHE] - getBlocks');
    const { id } = req.params;
    if (!id) {
      return res.status(400).send();
    }
    const blocks = await api.getBlocks({
      all: isPaying(res.locals),
      createdAt: '',
      lastEditedAt: '',
      id,
      type: 'page',
    });
    res.json(blocks);
  }

  async getBlock(req: Request, res: Response) {
    const api = await this.service.getNotionAPI(res.locals.owner);
    const { id } = req.params;
    if (!id) {
      return res.status(400).send();
    }
    const block = await api.getBlock(id);
    res.json(block);
  }

  async createBlock(req: Request, res: Response) {
    const api = await this.service.getNotionAPI(res.locals.owner);
    const { id } = req.params;
    if (!id) {
      return res.status(400).send();
    }
    const block = await api.createBlock(id, req.body.newBlock);
    res.json(block);
  }

  async deleteBlock(req: Request, res: Response) {
    const api = await this.service.getNotionAPI(res.locals.owner);
    const { id } = req.params;
    if (!id) {
      return res.status(400).send();
    }
    const block = await api.deleteBlock(id);
    return res.json(block);
  }

  async renderBlock(req: Request, res: Response) {
    const { id } = req.params;
    if (!this.service.isValidUUID(id)) {
      return res.status(400).send();
    }
    const query = id.replace(/-/g, '');
    const api = await this.service.getNotionAPI(res.locals.owner);
    const blockId = getNotionId(query) ?? query;
    const block = await api.getBlock(blockId);
    const settings = new CardOption(CardOption.LoadDefaultOptions());
    let handler = new BlockHandler(
      new CustomExporter('x', new Workspace(true, 'fs').location),
      api,
      settings
    );
    await handler.getBackSide(block as BlockObjectResponse, false);
    const frontSide = await blockToStaticMarkup(
      handler,
      block as BlockObjectResponse
    );
    return res.json({ html: frontSide });
  }

  async getDatabase(req: Request, res: Response) {
    const { id } = req.params;
    if (!this.service.isValidUUID(id)) {
      return res.status(400).send();
    }
    try {
      const database = await this.service.getNotionDatabaseBlock(
        id,
        res.locals.owner
      );
      return res.json(database);
    } catch (error) {
      console.info('Get database failed');
      if (toNotionUploadError(error) != null) {
        return this.sendNotionError(error, res, 'database');
      }
      console.error(error);
      res.status(500).json({
        message:
          'Failed to load the Notion database. It may have been deleted or access was revoked.',
      });
    }
  }

  async queryDatabase(req: Request, res: Response) {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ message: 'Missing database id.' });
    }
    try {
      const api = await this.service.getNotionAPI(res.locals.owner);
      const results = await api.queryDatabase(id);
      res.json(results);
    } catch (error) {
      console.info('Query database failed');
      this.sendNotionError(error, res, 'database');
    }
  }

  async previewDatabase(req: Request, res: Response) {
    const rawId = req.params.id;
    if (!rawId) {
      return res.status(400).json({ message: 'Missing database id.' });
    }
    const id = getNotionId(rawId) ?? rawId.replaceAll('-', '');

    try {
      const api = await this.service.getNotionAPI(res.locals.owner);
      const useCase = new GetDatabasePreviewUseCase(api);
      const preview = await useCase.execute(id, res.locals.owner);
      return res.json(preview);
    } catch (error) {
      if (
        error instanceof APIResponseError &&
        error.code === APIErrorCode.ObjectNotFound
      ) {
        return res.status(404).json({
          message:
            'This database is no longer available. It may have been deleted or moved in Notion.',
        });
      }
      console.info('Preview database failed');
      return this.sendNotionError(error, res, 'database');
    }
  }

  async previewPage(req: Request, res: Response) {
    const rawId = req.params.id;
    if (!rawId) {
      return res.status(400).json({ message: 'Missing page id.' });
    }
    const id = getNotionId(rawId) ?? rawId.replaceAll('-', '');

    const pageSize = clampPageSize(req.query.page_size);
    const startCursor =
      typeof req.query.cursor === 'string' && req.query.cursor.length > 0
        ? req.query.cursor
        : undefined;
    const parentIsBlock = req.query.parent === 'block';

    try {
      const api = await this.service.getNotionAPI(res.locals.owner);
      const [response, rules] = await Promise.all([
        api.listBlocksPage(id, { pageSize, startCursor }),
        ParserRules.Load(res.locals.owner, id),
      ]);
      const classifyRules = { flashcardTypes: rules.flaschardTypeNames() };

      const blocks = response.results
        .filter((block): block is BlockObjectResponse => isFullBlock(block))
        .map((block) => toPreviewBlock(block, classifyRules));

      const payload: Record<string, unknown> = {
        blocks,
        nextCursor: response.next_cursor,
        hasMore: response.has_more,
      };

      if (!startCursor && !parentIsBlock) {
        const meta = await lookupPageMeta(api, id);
        if (meta) Object.assign(payload, meta);
      }

      res.json(payload);
    } catch (error) {
      if (
        error instanceof APIResponseError &&
        error.code === APIErrorCode.ObjectNotFound
      ) {
        return res.status(404).json({
          message:
            "We couldn't find that Notion page. It may have been deleted or access was revoked.",
        });
      }
      console.info('Preview page failed');
      this.sendNotionError(error, res, 'preview');
    }
  }

  async disconnect(_req: Request, res: Response) {
    try {
      const deletion = await this.service.disconnect(res.locals.owner);
      res.status(200).send({ didDelete: deletion });
    } catch (err) {
      console.info('Disconnect from Notion failed');
      console.error(err);
      res.status(500).send({ didDelete: false });
    }
  }
}

export default NotionController;
