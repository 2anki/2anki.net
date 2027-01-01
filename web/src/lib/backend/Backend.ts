import { getNotionObjectTitle } from 'get-notion-object-title';
import { forgetPendingUpload } from '../upload/pendingUpload';
import { forgetHeldFiles } from '../upload/heldFile';
import { forgetLastDeck } from '../upload/lastDeck';
import { NotionResource } from '../interfaces/NotionResource';
import type JobResponse from '@server/types/JobResponse';
import type { RescueRule } from '@server/types/RescueCandidate';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type { AnkiWebSyncStatus } from '@server/types/ankify/AnkiWebSyncStatus';
import type { DeckMaturityResult as DeckMaturity } from '@server/types/ankify/DeckMaturity';
import type {
  LeechNote,
  LeechNoteField,
  ListLeechesResult as LeechList,
} from '@server/types/ankify/Leeches';
import type { ReviewCard as ReviewQueueCard } from '@server/types/ankify/Review';
import { cancelPendingSync } from '../data_layer/userPreferencesSync';
import AnkifyClient from '../interfaces/AnkifyClient';
import { AppStoreLinks } from '../interfaces/AppStoreLinks';
import { ConnectionInfo } from '../interfaces/ConnectionInfo';
import NotionObject from '../interfaces/NotionObject';
import UserUpload from '../interfaces/UserUpload';
import isOfflineMode from '../isOfflineMode';
import getObjectIcon, { ObjectIcon } from '../notion/getObjectIcon';
import { Rules, Settings } from '../types';
import { UserNotice, isIntentionalBackendNotice } from '../errors/UserNotice';
import { SignOutFailedError } from '../errors/SignOutFailedError';
import { SignOutEverywhereFailedError } from '../errors/SignOutEverywhereFailedError';
import {
  isUploadErrorCode,
  type UploadErrorBody,
} from '../../types/UploadErrorBody';
import { AnkifyStats } from '../../pages/AnkifyPage/stats/types';
import {
  del,
  get,
  getLoginURL,
  patch,
  post,
  put,
  redirectToLogin,
} from './api';
import { getResourceUrl } from './getResourceUrl';
import { getStoredPassToken } from '../anonymousPass';
import {
  monthlyLimitRefusalFromBody,
  type MonthlyLimitRefusal,
} from '../limits/monthlyLimitRefusal';
import { clearAiPreviewCheckout } from '../../components/AiPreviewGate/aiPreviewCheckout';
import {
  BAD_GATEWAY,
  BAD_REQUEST,
  CONFLICT,
  GATEWAY_TIMEOUT,
  NOT_FOUND,
  OK,
  SERVICE_UNAVAILABLE,
  TOO_MANY_REQUESTS,
  UNAUTHORIZED,
} from './http';
import { landingCampaignParams } from '../adClick';
import {
  CheckoutConflict,
  readCheckoutConflict,
} from '../checkout/checkoutConflict';
import type { ConversionReport } from '../interfaces/ConversionReport';
import type { ConnectorCheckoutLabels } from '../interfaces/ConnectorCheckoutLabels';

export type ConversionOutcome = 'success' | 'failure';

export interface EmojiFeedbackContext {
  jobId?: number | null;
  uploadId?: number | null;
  inputFormat?: string | null;
  fileFormat?: string | null;
  outcome?: ConversionOutcome | null;
}

export interface EmojiFeedbackReceipt {
  id: number;
  token: string;
}

const RECOVERY_BUSY_STATUSES = new Set([
  TOO_MANY_REQUESTS,
  BAD_GATEWAY,
  SERVICE_UNAVAILABLE,
  GATEWAY_TIMEOUT,
]);

export class RecoveryStorageBusyError extends Error {
  constructor() {
    super('Recovery storage is busy');
    this.name = 'RecoveryStorageBusyError';
  }
}

export class RecoveryUnavailableError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Recovery download failed: ${status}`);
    this.name = 'RecoveryUnavailableError';
    this.status = status;
  }
}

export class TrackerSchemaError extends Error {
  readonly missing: string[];

  constructor(message: string, missing: string[]) {
    super(message);
    this.name = 'TrackerSchemaError';
    this.missing = missing;
  }
}

export type {
  AnkiWebSyncStatus,
  DeckMaturity,
  LeechList,
  LeechNote,
  LeechNoteField,
  ReviewQueueCard,
};

export type AnkiWebSyncErrorCode = 'anki_web_sync_failed';

export type ExportDayErrorCode = 'tracker_property_invalid' | 'day_failed';

export type AnkifySendErrorCode = 'card_failed' | 'media_failed';

export type ReviewQueue =
  | { connected: true; cardIds: number[] }
  | { connected: false; reason: 'offline' }
  | { connected: false; reason: 'error' };

export interface CheckoutReceipt {
  amount: number;
  currency: string;
  kind: string;
  anonymous: boolean;
  transactionId: string;
}

export type CheckoutReceiptResult =
  | { status: 'ok'; receipt: CheckoutReceipt }
  | { status: 'not_found' }
  | { status: 'transient' };

export type ReviewCard =
  | { connected: true; card: ReviewQueueCard | null }
  | { connected: false; reason: 'offline' }
  | { connected: false; reason: 'error' };

export interface HeldDeckSummary {
  cardCount: number;
  cardsHeldBack: number;
}

function isHeldDeckSummary(value: unknown): value is HeldDeckSummary {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as HeldDeckSummary).cardCount === 'number' &&
    typeof (value as HeldDeckSummary).cardsHeldBack === 'number'
  );
}

export interface ClaimHeldDeckResult {
  status: number;
  downloadKey: string | null;
  cardCount: number | null;
  deckName: string | null;
  kind: 'signup' | 'plan' | null;
  error: UploadErrorBody | null;
  // Present when a free sign-up claim was cut, at the preview or at the cards
  // left this month, with answered cards past the cut.
  cardsHeldBack?: number;
  heldForPlan?: boolean;
  cutAt?: 'preview' | 'month';
  deckCardCap?: number;
  // Other decks saved for the plan that the same claim built into My decks.
  alsoClaimed?: number;
  // Lines with no answer the card limit left out of the claimed deck.
  cardsLeftOut?: number;
  monthlyLimit?: MonthlyLimitRefusal;
}

function toClaimError(body: unknown): UploadErrorBody | null {
  if (body == null || typeof body !== 'object') return null;
  const { code, message, empty_reason } = body as Record<string, unknown>;
  if (!isUploadErrorCode(code) || typeof message !== 'string') return null;
  const error: UploadErrorBody = { code, message };
  if (typeof empty_reason === 'string') {
    error.empty_reason = empty_reason as UploadErrorBody['empty_reason'];
  }
  return error;
}

export interface CheckoutPrices {
  cohort: 'legacy' | 'v2';
  legacy: boolean;
  monthly: { cents: number };
  annual: { cents: number };
  lockInDeadline: string | null;
}

export type SetAiProviderResult = 'saved' | 'not_offered' | 'failed';

export type DeleteAccountProof = { password: string } | { code: string };

export type DeleteAccountProofMethod = 'password' | 'email_code';

async function readSearchBody(response: Response) {
  if (response.ok) {
    return response.json();
  }
  return response.json().catch(() => ({}));
}

function deleteFailed(
  what: string,
  status: number
): Error & { status: number; method: string } {
  return Object.assign(new Error(`Failed to delete ${what}: ${status}`), {
    status,
    method: 'DELETE',
  });
}

export class Backend {
  public baseURL = '/api/';

  async logout() {
    const signOut = isOfflineMode()
      ? { ok: true as const }
      : await this.endServerSession('users/logout');
    await this.forgetLocalData();
    if (!signOut.ok) {
      throw new SignOutFailedError(signOut.status);
    }
    globalThis.location.href = '/';
  }

  async logoutEverywhere() {
    const signOut = await this.endServerSession('users/logout-everywhere');
    if (!signOut.ok) {
      throw new SignOutEverywhereFailedError(signOut.status);
    }
    if (signOut.alreadySignedOut) {
      throw new SignOutEverywhereFailedError(401);
    }
    await this.forgetLocalData();
    globalThis.location.href = '/login';
  }

  private async forgetLocalData() {
    cancelPendingSync();
    localStorage.clear();
    sessionStorage.clear();
    await forgetPendingUpload();
    await forgetHeldFiles();
    await forgetLastDeck();
  }

  private async endServerSession(
    path: string
  ): Promise<
    | { ok: true; alreadySignedOut: boolean }
    | { ok: false; status: number | null }
  > {
    let response: Response;
    try {
      response = await post(`${this.baseURL}${path}`, {});
    } catch {
      return { ok: false, status: null };
    }
    if (response.ok) return { ok: true, alreadySignedOut: false };
    if (response.status === 401) return { ok: true, alreadySignedOut: true };
    return { ok: false, status: response.status };
  }

  async getNotionConnectionInfo(): Promise<ConnectionInfo> {
    return get(`${this.baseURL}notion/get-notion-link`);
  }

  async getAppStoreLinks(): Promise<AppStoreLinks> {
    return get(`${this.baseURL}app-store`);
  }

  saveSettings(settings: Settings) {
    return post(`${this.baseURL}settings/create/${settings.object_id}`, {
      settings,
    });
  }

  async getSettings(id: string): Promise<Settings['payload'] | null> {
    const result = await get(`${this.baseURL}settings/find/${id}`);
    if (!result) {
      return null;
    }
    return result.payload;
  }

  async saveRules(
    id: string,
    flashcard: string[],
    deck: string[],
    subDecks: string[],
    tags: string,
    email: boolean
  ): Promise<void> {
    const payload = {
      FLASHCARD: flashcard.join(','),
      DECK: deck.join(','),
      SUB_DECKS: subDecks.join(','),
      TAGS: tags,
      EMAIL_NOTIFICATION: email,
    };
    const response = await post(`${this.baseURL}rules/create/${id}`, {
      payload,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      throw new Error(
        typeof body?.message === 'string'
          ? body.message
          : `Failed to save rules: ${response.status}`
      );
    }
  }

  async getRules(id: string): Promise<Rules | null> {
    try {
      const findRules = async () => get(`${this.baseURL}rules/find/${id}`);
      const result = await findRules();
      if (!result) {
        return null;
      }
      return result;
    } catch (error) {
      if (!(error instanceof SyntaxError)) {
        console.error('getRules failed, falling back to empty rule', error);
      }
      return null;
    }
  }

  async setAiProvider(provider: string): Promise<SetAiProviderResult> {
    const response = await put(`${this.baseURL}users/ai-provider`, {
      provider,
    });
    if (response.ok) return 'saved';
    if (response.status === UNAUTHORIZED) {
      redirectToLogin();
      throw this.authRequiredError('PUT');
    }
    const body: unknown = await response.json().catch(() => null);
    const code =
      body != null && typeof body === 'object' && 'code' in body
        ? body.code
        : null;
    return code === 'ai_provider_not_offered' ? 'not_offered' : 'failed';
  }

  deleteSettings(pageId: string) {
    return post(`${this.baseURL}settings/delete/${pageId}`, {
      object_id: pageId,
    });
  }

  async resetUserCardOptions(): Promise<void> {
    const response = await del(
      `${this.baseURL}users/me/preferences/card-options`
    );
    if (response?.status === UNAUTHORIZED) {
      redirectToLogin();
      throw this.authRequiredError('DELETE');
    }
    if (response != null && !response.ok) {
      throw new Error(`Failed to reset card options: ${response.status}`);
    }
  }

  async deleteRules(pageId: string): Promise<void> {
    const response = await del(`${this.baseURL}rules/${pageId}`);
    if (response != null && !response.ok) {
      throw new Error(`Failed to delete rules: ${response.status}`);
    }
  }

  async listSettings(): Promise<{
    items: { pageId: string; title: string | null; updatedAt: string | null }[];
  }> {
    const result = await get(`${this.baseURL}settings/list`);
    if (!result) {
      return { items: [] };
    }
    return result;
  }

  async deleteAllUserSettings(): Promise<void> {
    const response = await del(`${this.baseURL}users/me/settings`);
    if (response != null && !response.ok) {
      throw new Error(`Failed to reset all pages: ${response.status}`);
    }
  }

  async searchTopLevelPages(query: string): Promise<NotionObject[]> {
    const favorites = await this.getFavorites();
    const url = `${this.baseURL}notion/top-level-pages`;
    const response = await post(url, { query });
    const data = await readSearchBody(response);
    if (!response.ok) {
      throw this.searchFailure(response.status, data, url);
    }
    if ('message' in data) {
      if (
        data.code === 'notion_unauthorized' ||
        isIntentionalBackendNotice(data.message)
      ) {
        throw new UserNotice(data.message, data.code);
      }
      throw new Error(data.message);
    }
    if (!data?.results) {
      return [];
    }
    return data.results.map(
      (p: {
        id: string;
        object: string;
        title: string;
        url: string | null;
        icon?: unknown;
        parent: { type: string };
      }) => ({
        object: p.object,
        title: p.title,
        icon: getObjectIcon(p as unknown as ObjectIcon),
        url: p.url ?? '',
        id: p.id,
        isFavorite: favorites.some((f) => f.id === p.id),
        parent: p.parent,
      })
    );
  }

  // The search POST reads its body here instead of going through api.ts's
  // taggedHttpError, so a failed response must be tagged with its status —
  // otherwise an expired session's 401 slips past reportClientError's
  // expected-client-fault filter and lands in /ops/errors as a crash.
  private searchFailure(
    status: number,
    data: { message?: unknown; code?: unknown },
    url: string
  ): Error {
    const message =
      typeof data.message === 'string'
        ? data.message
        : `Search failed (${status})`;
    if (
      data.code === 'notion_unauthorized' ||
      isIntentionalBackendNotice(message)
    ) {
      return new UserNotice(
        message,
        typeof data.code === 'string' ? data.code : undefined
      );
    }
    if (status === UNAUTHORIZED) {
      redirectToLogin();
    }
    const error = new Error(message) as Error & {
      status?: number;
      method?: string;
      url?: string;
      code?: string;
    };
    error.status = status;
    error.method = 'POST';
    error.url = url;
    if (typeof data.code === 'string') error.code = data.code;
    return error;
  }

  async search(query: string): Promise<NotionObject[]> {
    const favorites = await this.getFavorites();

    const isObjectId = query.replaceAll('-', '').length === 32;
    let data;
    if (isObjectId) {
      let res: NotionObject | null = null;
      try {
        res = await this.getPage(query);
      } catch {
        res = null;
      }
      if (res?.data) {
        data = { results: [res.data] };
      } else {
        let dbResult: NotionObject | null = null;
        try {
          dbResult = await this.getDatabase(query);
        } catch {
          dbResult = null;
        }
        if (dbResult?.data) {
          data = { results: [dbResult.data] };
        } else {
          data = { results: [] };
        }
      }
    } else {
      const url = `${this.baseURL}notion/pages`;
      const response = await post(url, { query });
      data = await readSearchBody(response);
      if (!response.ok) {
        throw this.searchFailure(response.status, data, url);
      }
    }

    if ('message' in data) {
      if (
        data.code === 'notion_unauthorized' ||
        isIntentionalBackendNotice(data.message)
      ) {
        throw new UserNotice(data.message, data.code);
      }
      throw new Error(data.message);
    }

    if (data?.results) {
      return data.results
        .map((p: NotionResource) => {
          const parentType = (p as { parent?: { type?: string } }).parent?.type;
          return {
            object: p.object,
            title: getNotionObjectTitle(p, { emoji: false }) ?? '',
            icon: getObjectIcon(p),
            url: getResourceUrl(p),
            id: p.id,
            isFavorite: favorites.some((f) => f.id === p.id),
            parent: parentType == null ? undefined : { type: parentType },
          };
        })
        .filter((entry: NotionObject) => entry.title.trim().length > 0);
    }
    return [];
  }

  async getPage(
    pageId: string,
    isFavorite: boolean = false
  ): Promise<NotionObject | null> {
    const data = await get(`${this.baseURL}notion/page/${pageId}`);
    return {
      object: data.object,
      title: getNotionObjectTitle(data, { emoji: false }),
      icon: getObjectIcon(data),
      url: data.url as string,
      id: data.id,
      data,
      isFavorite,
    };
  }

  async getDatabase(
    id: string | undefined,
    isFavorite: boolean = false
  ): Promise<NotionObject | null> {
    if (!id) {
      throw new Error('No id provided');
    }

    const data = await get(`${this.baseURL}notion/database/${id}`);
    return {
      object: data.object,
      title: getNotionObjectTitle(data, { emoji: false }),
      icon: getObjectIcon(data),
      url: data.url as string,
      id: data.id,
      data,
      isFavorite,
    };
  }

  async getDatabasePreview(id: string): Promise<DatabasePreviewResponse> {
    return get(
      `${this.baseURL}notion/database/${encodeURIComponent(id)}/preview`
    );
  }

  async getUploads(): Promise<UserUpload[]> {
    return get(`${this.baseURL}upload/mine`);
  }

  async getHeldDeck(): Promise<HeldDeckSummary | null> {
    const response = await fetch(`${this.baseURL}upload/claim`, {
      credentials: 'include',
    });
    if (response.status !== OK) {
      return null;
    }
    const body: unknown = await response.json().catch(() => null);
    return isHeldDeckSummary(body) ? body : null;
  }

  async getAnonymousRecoveredDeck(token: string): Promise<Blob | null> {
    const response = await fetch(
      `${this.baseURL}download/recover/${encodeURIComponent(token)}`,
      { credentials: 'include' }
    );
    if (RECOVERY_BUSY_STATUSES.has(response.status)) {
      throw new RecoveryStorageBusyError();
    }
    if (response.status === NOT_FOUND || response.status === BAD_REQUEST) {
      return null;
    }
    if (response.status !== OK) {
      throw new RecoveryUnavailableError(response.status);
    }
    const contentType = response.headers?.get('Content-Type') ?? '';
    if (!contentType.includes('application/octet-stream')) {
      return null;
    }
    const deck = await response.blob();
    return deck.size > 0 ? deck : null;
  }

  async resumeAiPreview(passToken?: string): Promise<Response> {
    const token = passToken ?? getStoredPassToken();
    const headers: Record<string, string> =
      token == null ? {} : { 'X-Pass-Token': token };
    return fetch(`${this.baseURL}upload/ai-preview/resume`, {
      method: 'post',
      credentials: 'include',
      headers,
    });
  }

  async claimHeldDeckWithPass(
    passToken: string,
    cardOptions: Record<string, string>
  ): Promise<Response> {
    return fetch(`${this.baseURL}upload/claim/pass`, {
      method: 'post',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Pass-Token': passToken,
      },
      body: JSON.stringify(cardOptions),
    });
  }

  async claimRecoveryDeck(
    recoveryToken: string,
    deckName: string
  ): Promise<number> {
    try {
      const response = await post(`${this.baseURL}upload/claim/recovery`, {
        recoveryToken,
        deckName,
      });
      return response.status;
    } catch {
      return 0;
    }
  }

  async claimHeldDeck(): Promise<ClaimHeldDeckResult> {
    const response = await post(`${this.baseURL}upload/claim`, {});
    if (response.status === OK) {
      const body = (await response.json().catch(() => ({}))) as {
        downloadKey?: string | null;
        cardCount?: number | null;
        deckName?: string | null;
        kind?: unknown;
        cardsHeldBack?: unknown;
        heldForPlan?: unknown;
        cutAt?: unknown;
        alsoClaimed?: unknown;
        cardsLeftOut?: unknown;
        deckCardCap?: unknown;
      };
      return {
        status: OK,
        downloadKey: body.downloadKey ?? null,
        cardCount: body.cardCount ?? null,
        deckName: body.deckName ?? null,
        kind: body.kind === 'plan' || body.kind === 'signup' ? body.kind : null,
        error: null,
        ...(typeof body.cardsHeldBack === 'number'
          ? {
              cardsHeldBack: body.cardsHeldBack,
              heldForPlan: body.heldForPlan === true,
              cutAt:
                body.cutAt === 'month'
                  ? ('month' as const)
                  : ('preview' as const),
            }
          : {}),
        ...(typeof body.alsoClaimed === 'number' &&
        Number.isInteger(body.alsoClaimed) &&
        body.alsoClaimed > 0
          ? { alsoClaimed: body.alsoClaimed }
          : {}),
        ...(typeof body.cardsLeftOut === 'number' &&
        Number.isInteger(body.cardsLeftOut) &&
        body.cardsLeftOut > 0
          ? { cardsLeftOut: body.cardsLeftOut }
          : {}),
        ...(typeof body.deckCardCap === 'number' &&
        Number.isInteger(body.deckCardCap) &&
        body.deckCardCap > 0
          ? { deckCardCap: body.deckCardCap }
          : {}),
      };
    }
    const failure: unknown = await response.json().catch(() => null);
    const monthlyLimit = monthlyLimitRefusalFromBody(failure);
    return {
      status: response.status,
      downloadKey: null,
      cardCount: null,
      deckName: null,
      kind: null,
      error: toClaimError(failure),
      ...(monthlyLimit == null ? {} : { monthlyLimit }),
    };
  }

  async getDropboxUploads(offset = 0): Promise<DropboxUpload[]> {
    return get(`${this.baseURL}upload/dropbox/mine?offset=${offset}`);
  }

  async deleteDropboxUpload(id: number): Promise<void> {
    const response = await del(`${this.baseURL}upload/dropbox/mine/${id}`);
    if (response == null) {
      throw new Error('Failed to delete Dropbox upload');
    }
    if (!response.ok) {
      throw deleteFailed('Dropbox upload', response.status);
    }
  }

  async getGoogleDriveUploads(offset = 0): Promise<GoogleDriveUpload[]> {
    return get(`${this.baseURL}upload/google_drive/mine?offset=${offset}`);
  }

  async deleteGoogleDriveUpload(id: string): Promise<void> {
    const response = await del(
      `${this.baseURL}upload/google_drive/mine/${encodeURIComponent(id)}`
    );
    if (response == null) {
      throw new Error('Failed to delete Google Drive upload');
    }
    if (!response.ok) {
      throw deleteFailed('Google Drive upload', response.status);
    }
  }

  async getJobs(): Promise<JobResponse[]> {
    return get(`${this.baseURL}upload/jobs`);
  }

  // 404 means "no report stored" (pre-report jobs, failed jobs) — a normal
  // state the report modal renders from the legacy signal payload instead.
  async getJobReport(jobId: string): Promise<ConversionReport | null> {
    try {
      return await get(
        `${this.baseURL}upload/jobs/${encodeURIComponent(jobId)}/report`
      );
    } catch (error) {
      if ((error as { status?: number }).status === NOT_FOUND) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Tell the backend that user wants to delete this upload.
   * @param key upload key to delete
   * @returns whether the deletion was successful or throws an error
   */
  async deleteUpload(key: string): Promise<void> {
    const response = await del(`${this.baseURL}upload/mine/${key}`);
    if (response && !response.ok) {
      throw deleteFailed('upload', response.status);
    }
  }

  async deleteJob(id: JobsId) {
    const response = await del(`${this.baseURL}upload/jobs/${id}`);
    if (response && !response.ok) {
      if (response.status === CONFLICT) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(
          errorData.message || 'Cannot delete job while it is in progress'
        );
      }
      throw new Error(
        `Failed to delete job: ${response.status} ${response.statusText}`
      );
    }
  }

  async restartClaudeJob(jobId: string) {
    const response = await post(
      `${this.baseURL}upload/jobs/${jobId}/restart`,
      {}
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        code?: string;
      };
      const error = new Error(
        body.message ??
          body.error ??
          `Restart failed with status ${response.status}`
      ) as Error & { status?: number; code?: string };
      error.status = response.status;
      error.code = body.code;
      throw error;
    }
    return response;
  }

  async convert(
    id: string,
    type: string | null,
    title: string | null,
    fieldMapping?: { frontField: string; backField: string },
    rescueRule?: RescueRule
  ): Promise<Response> {
    const link = `${this.baseURL}notion/convert`;
    return post(link, { id, type, title, ...fieldMapping, rescueRule });
  }

  // A 401 here is an expired/invalid session, not a failed toggle — tag it
  // and redirect the same way the search fix at searchFailure() above does,
  // so classifyError shows "Session expired" instead of a generic failure
  // and reportClientError's expected-client-fault filter keeps it out of
  // /ops/errors.
  private authRequiredError(method: string): Error {
    const error = new Error('Authentication required') as Error & {
      status?: number;
      method?: string;
    };
    error.status = UNAUTHORIZED;
    error.method = method;
    return error;
  }

  async addFavorite(id: string, type: string | null): Promise<boolean> {
    const response = await post(`${this.baseURL}favorite/create`, { id, type });
    if (response.status === UNAUTHORIZED) {
      redirectToLogin();
      throw this.authRequiredError('POST');
    }
    return response.status === OK;
  }

  async deleteFavorite(id: string): Promise<boolean> {
    const response = await post(`${this.baseURL}favorite/remove`, { id });
    if (response.status === UNAUTHORIZED) {
      redirectToLogin();
      throw this.authRequiredError('POST');
    }
    return response.status === OK;
  }

  async getFavorites(): Promise<NotionObject[]> {
    try {
      const favorites = await get(`${this.baseURL}favorite`, {
        redirect: false,
      });
      return favorites.map((f: NotionResource) => ({
        object: f,
        title: getNotionObjectTitle(f, { emoji: false }),
        icon: getObjectIcon(f),
        url: getResourceUrl(f),
        id: f.id,
        data: f,
        isFavorite: true,
      }));
    } catch (error) {
      console.error('getFavorites failed', error);
      return [];
    }
  }

  async login(email: string, password: string): Promise<Response> {
    return post(`${getLoginURL(this.baseURL)}${globalThis.location.search}`, {
      email,
      password,
    });
  }

  async requestMagicLink(
    email: string,
    purpose: 'login' | 'password_reset' = 'login',
    redirect?: string
  ): Promise<Response> {
    const body: Record<string, string> = { email, purpose };
    if (redirect != null && redirect.length > 0) {
      body.redirect = redirect;
    }
    return post(`${this.baseURL}users/magic-link`, body);
  }

  async validateMagicToken(
    token: string,
    redirect?: string
  ): Promise<Response> {
    const query =
      redirect != null && redirect.length > 0
        ? `?redirect=${encodeURIComponent(redirect)}`
        : '';
    const response = await fetch(
      `${this.baseURL}users/magic/${token}${query}`,
      {
        credentials: 'include',
      }
    );
    return response;
  }

  async confirmMagicLink(token: string, redirect?: string): Promise<Response> {
    const body: Record<string, string> = { token };
    if (redirect != null && redirect.length > 0) {
      body.redirect = redirect;
    }
    return post(`${this.baseURL}users/magic/confirm`, body);
  }

  async newPassword(password: string, token: string): Promise<Response> {
    return post(`${this.baseURL}users/new-password`, {
      password,
      reset_token: token,
    });
  }

  async register(
    name: string,
    email: string,
    password: string,
    source?: string | null
  ): Promise<Response> {
    const endpoint = `${this.baseURL}users/register`;
    const payload: Record<string, string> = { name, email, password };
    if (source != null && source.length > 0) {
      payload.source = source;
    }
    return post(endpoint, payload);
  }

  async deleteAccount(proof: DeleteAccountProof): Promise<Response> {
    return post(`${this.baseURL}users/delete-account`, proof);
  }

  async getDeleteAccountProofMethod(): Promise<DeleteAccountProofMethod> {
    try {
      const body = (await get(`${this.baseURL}users/delete-account/proof`)) as {
        method?: unknown;
      } | null;
      return body?.method === 'email_code' ? 'email_code' : 'password';
    } catch {
      return 'password';
    }
  }

  async requestDeleteAccountCode(): Promise<Response> {
    return post(`${this.baseURL}users/delete-account/code`, {});
  }

  async markAnkifyWelcomeSeen(): Promise<void> {
    await post(`${this.baseURL}users/debug/ankify-welcome-seen`, {});
  }

  async getCheckoutPrices(): Promise<CheckoutPrices | null> {
    try {
      const body = (await get(`${this.baseURL}checkout/prices`)) as unknown;
      if (body == null || typeof body !== 'object') {
        return null;
      }
      const parsed = body as Partial<CheckoutPrices>;
      if (
        parsed.monthly?.cents == null ||
        parsed.annual?.cents == null ||
        typeof parsed.legacy !== 'boolean'
      ) {
        return null;
      }
      return {
        cohort: parsed.cohort === 'legacy' ? 'legacy' : 'v2',
        legacy: parsed.legacy,
        monthly: { cents: parsed.monthly.cents },
        annual: { cents: parsed.annual.cents },
        lockInDeadline: parsed.lockInDeadline ?? null,
      };
    } catch {
      return null;
    }
  }

  async startUnlimitedCheckout(
    interval: 'month' | 'year',
    variant?: string,
    surface?: string,
    replaceLapsed = false,
    connector?: ConnectorCheckoutLabels
  ): Promise<
    { url: string } | { status: 'unavailable' | 'error' } | CheckoutConflict
  > {
    try {
      const response = await post(`${this.baseURL}checkout/unlimited`, {
        interval,
        variant,
        surface,
        campaign: landingCampaignParams(),
        ...(replaceLapsed === true ? { replaceLapsed: true } : {}),
        ...(connector == null ? {} : { connector }),
      });
      if (response.status === 503) {
        return { status: 'unavailable' };
      }
      if (response.status === CONFLICT) {
        return (await readCheckoutConflict(response)) ?? { status: 'error' };
      }
      if (!response.ok) {
        return { status: 'error' };
      }
      const body = (await response.json().catch(() => null)) as {
        url?: string;
      } | null;
      if (body?.url != null) {
        return { url: body.url };
      }
      return { status: 'error' };
    } catch {
      return { status: 'error' };
    }
  }

  async getCheckoutReceipt(sessionId: string): Promise<CheckoutReceiptResult> {
    try {
      const response = await fetch(
        `${this.baseURL}checkout/receipt?session_id=${encodeURIComponent(sessionId)}`,
        { credentials: 'include' }
      );
      if (!response.ok) {
        if (response.status === 429 || response.status >= 500) {
          return { status: 'transient' };
        }
        return { status: 'not_found' };
      }
      const body = (await response.json()) as {
        amount?: unknown;
        currency?: unknown;
        kind?: unknown;
        anonymous?: unknown;
        transactionId?: unknown;
      } | null;
      if (
        body == null ||
        typeof body !== 'object' ||
        typeof body.amount !== 'number' ||
        typeof body.currency !== 'string' ||
        typeof body.kind !== 'string' ||
        typeof body.transactionId !== 'string'
      ) {
        return { status: 'not_found' };
      }
      return {
        status: 'ok',
        receipt: {
          amount: body.amount,
          currency: body.currency,
          kind: body.kind,
          anonymous: body.anonymous === true,
          transactionId: body.transactionId,
        },
      };
    } catch {
      return { status: 'transient' };
    }
  }

  async startPassCheckout(
    kind: '24h' | '7d' | '120d',
    variant?: string,
    surface?: string,
    connector?: ConnectorCheckoutLabels,
    claimUid?: string
  ): Promise<
    { url: string } | { status: 'unavailable' | 'error' } | CheckoutConflict
  > {
    if (surface !== 'ai-preview') {
      clearAiPreviewCheckout();
    }
    const path = `checkout/pass/${kind}`;
    try {
      const response = await post(`${this.baseURL}${path}`, {
        variant,
        surface,
        campaign: landingCampaignParams(),
        ...(connector == null ? {} : { connector }),
        ...(claimUid == null ? {} : { claim_uid: claimUid }),
      });
      if (response.status === 503) {
        return { status: 'unavailable' };
      }
      if (response.status === CONFLICT) {
        return (await readCheckoutConflict(response)) ?? { status: 'error' };
      }
      if (!response.ok) {
        return { status: 'error' };
      }
      const body = (await response.json().catch(() => null)) as {
        url?: string;
      } | null;
      if (body?.url != null) {
        return { url: body.url };
      }
      return { status: 'error' };
    } catch {
      return { status: 'error' };
    }
  }

  async startCreditPackCheckout(
    source: string
  ): Promise<{ url: string } | { status: 'unavailable' | 'error' }> {
    try {
      const response = await post(`${this.baseURL}checkout/credit-pack`, {
        source,
        campaign: landingCampaignParams(),
      });
      if (response.status === 503) {
        return { status: 'unavailable' };
      }
      if (!response.ok) {
        return { status: 'error' };
      }
      const body = (await response.json().catch(() => null)) as {
        url?: string;
      } | null;
      if (body?.url != null) {
        return { url: body.url };
      }
      return { status: 'error' };
    } catch {
      return { status: 'error' };
    }
  }

  async listAnkifyClients(): Promise<AnkifyClient[]> {
    const result = await get(`${this.baseURL}ankify/clients`);
    return result ?? [];
  }

  async provisionAnkifyClient(): Promise<AnkifyClient> {
    const response = await post(`${this.baseURL}ankify/clients`, {});
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      const error = new Error(
        body.message ?? 'Failed to provision client'
      ) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  async stopAnkifyClient(id: number): Promise<void> {
    const response = await del(`${this.baseURL}ankify/clients/${id}`);
    if (!response?.ok) {
      throw new Error('Failed to stop client');
    }
  }

  async respinAnkifyClient(): Promise<AnkifyClient> {
    const response = await post(`${this.baseURL}ankify/clients/respin`, {});
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(error.message ?? 'Failed to respin client');
    }
    return response.json();
  }

  async reissueAnkifySessionUrl(id: number): Promise<AnkifyClient> {
    const response = await post(
      `${this.baseURL}ankify/clients/${id}/reissue-session`,
      {}
    );
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(error.message ?? 'Failed to reissue session URL');
    }
    return response.json();
  }

  async getAnkifyExportSchedule(): Promise<{
    id: number;
    owner: number;
    database_id: string;
    time_of_day: string;
    timezone: string;
    date_range_days: number | null;
    enabled: boolean;
    last_run_at: string | null;
  } | null> {
    const result = await get(`${this.baseURL}ankify/exports/schedule`);
    return result ?? null;
  }

  async configureAnkifyExportSchedule(input: {
    databaseId: string;
    timeOfDay: string;
    timezone: string;
    dateRangeDays?: number | null;
    enabled: boolean;
  }): Promise<void> {
    const response = await post(`${this.baseURL}ankify/exports/schedule`, {
      database_id: input.databaseId,
      time_of_day: input.timeOfDay,
      timezone: input.timezone,
      date_range_days: input.dateRangeDays ?? null,
      enabled: input.enabled,
    });
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(error.message ?? 'Failed to configure schedule');
    }
  }

  async deleteAnkifyExportSchedule(): Promise<void> {
    const response = await del(`${this.baseURL}ankify/exports/schedule`);
    if (!response?.ok) {
      throw new Error('Failed to delete schedule');
    }
  }

  async listAnkifySubscriptions(): Promise<
    Array<{
      id: number;
      notion_page_id: string;
      notion_page_title: string | null;
      notion_page_url: string | null;
      notion_page_icon: string | null;
      target_deck: string | null;
      enabled: boolean;
      last_polled_at: string | null;
      last_synced_at: string | null;
      last_error: string | null;
    }>
  > {
    const result = await get(`${this.baseURL}ankify/subscriptions`);
    return result ?? [];
  }

  async subscribeAnkifyNotionPage(input: {
    notionPageId: string;
    notionPageTitle?: string | null;
    notionPageUrl?: string | null;
    notionPageIcon?: string | null;
    targetDeck?: string | null;
  }): Promise<{
    created: number;
    updated: number;
    conflicts: number;
    unchanged: number;
    errors: string[];
    anki_web_sync: AnkiWebSyncStatus;
    anki_web_sync_error: AnkiWebSyncErrorCode | null;
    diagnostic: {
      blocks_scanned: number;
      blocks_matched: number;
      pattern_hits: Record<string, number>;
      unmatched_samples?: string[];
    } | null;
  }> {
    const response = await post(`${this.baseURL}ankify/subscriptions`, {
      notion_page_id: input.notionPageId,
      notion_page_title: input.notionPageTitle,
      notion_page_url: input.notionPageUrl,
      notion_page_icon: input.notionPageIcon,
      ...(input.targetDeck === undefined
        ? {}
        : { target_deck: input.targetDeck ?? '' }),
    });
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      const error = new Error(
        body.message ?? 'Failed to subscribe page'
      ) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  async deleteAnkifySubscription(id: number): Promise<void> {
    const response = await del(`${this.baseURL}ankify/subscriptions/${id}`);
    if (!response?.ok) {
      throw new Error('Failed to delete subscription');
    }
  }

  async refreshAnkifySubscription(id: number): Promise<{
    created: number;
    updated: number;
    conflicts: number;
    unchanged: number;
    errors: string[];
    anki_web_sync: AnkiWebSyncStatus;
    anki_web_sync_error: AnkiWebSyncErrorCode | null;
    diagnostic: {
      blocks_scanned: number;
      blocks_matched: number;
      pattern_hits: Record<string, number>;
      unmatched_samples?: string[];
    } | null;
  }> {
    const response = await post(
      `${this.baseURL}ankify/subscriptions/${id}/refresh`,
      {}
    );
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      const error = new Error(
        body.message ?? 'Failed to update deck'
      ) as Error & {
        status?: number;
        retryAfterSeconds?: number;
      };
      error.status = response.status;
      if (typeof body.retry_after_seconds === 'number') {
        error.retryAfterSeconds = body.retry_after_seconds;
      }
      throw error;
    }
    return response.json();
  }

  async listAnkifyConflicts(): Promise<
    Array<{
      id: number;
      source_id: string;
      anki_note_id: number;
      kind: string;
      notion_snapshot: { front?: string; back?: string } | null;
      anki_snapshot: { front?: string; back?: string } | null;
      created_at: string;
    }>
  > {
    const result = await get(`${this.baseURL}ankify/conflicts?status=pending`);
    return result ?? [];
  }

  async resolveAnkifyConflict(
    id: number,
    resolution: 'keep_notion' | 'keep_anki' | 'dismissed'
  ): Promise<void> {
    const response = await post(
      `${this.baseURL}ankify/conflicts/${id}/resolve`,
      { resolution }
    );
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(error.message ?? 'Failed to resolve conflict');
    }
  }

  async openAnkifyConflictInAnki(id: number): Promise<{ opened: boolean }> {
    const response = await post(
      `${this.baseURL}ankify/conflicts/${id}/open-in-anki`,
      {}
    );
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(error.message ?? 'Failed to open in Anki');
    }
    const body = await response.json().catch(() => ({ opened: false }));
    return { opened: body.opened === true };
  }

  async checkAnkifyActiveClientReady(): Promise<{
    ready: boolean;
    reason?: 'no_active_client' | 'unreachable' | 'error';
    detail?: string;
  }> {
    const result = await get(`${this.baseURL}ankify/clients/active/ready`);
    return result ?? { ready: false, reason: 'unreachable' };
  }

  async checkAnkifyAnkiWebStatus(): Promise<{
    status:
      | 'linked'
      | 'unlinked'
      | 'unreachable'
      | 'no_active_client'
      | 'error';
    message?: string;
  }> {
    const response = await post(
      `${this.baseURL}ankify/clients/active/anki-web-status`,
      {}
    );
    if (response.status === UNAUTHORIZED) {
      redirectToLogin();
      throw this.authRequiredError('POST');
    }
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(body.message ?? 'Failed to check AnkiWeb');
    }
    return response.json();
  }

  async getAnkifyStats(): Promise<AnkifyStats> {
    const result = await get(`${this.baseURL}ankify/stats`);
    return result ?? { connected: false };
  }

  async getAnkifyActiveProfile(): Promise<string | null> {
    try {
      const result = await get(`${this.baseURL}ankify/active-profile`, {
        redirect: false,
      });
      const profile = result?.profile;
      return typeof profile === 'string' && profile.length > 0 ? profile : null;
    } catch {
      return null;
    }
  }

  async syncAnkifyToAnkiWeb(): Promise<void> {
    const response = await post(`${this.baseURL}ankify/sync-to-ankiweb`, {});
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(body.message ?? 'Failed to sync to AnkiWeb');
    }
  }

  async openAnkifyDeckInAnki(deck: string): Promise<{ opened: boolean }> {
    const response = await post(`${this.baseURL}ankify/gui-deck-overview`, {
      deck,
    });
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(body.message ?? 'Failed to open in Anki');
    }
    const body = await response.json().catch(() => ({ opened: false }));
    return { opened: body.opened === true };
  }

  async getAnkifyDeckMaturity(deck: string): Promise<DeckMaturity> {
    try {
      const result = await get(
        `${this.baseURL}ankify/deck-maturity?deck=${encodeURIComponent(deck)}`,
        { redirect: false }
      );
      if (result?.connected === true) {
        return {
          connected: true,
          matureCount: Number(result.matureCount ?? 0),
          total: Number(result.total ?? 0),
          avgIntervalDays: Number(result.avgIntervalDays ?? 0),
        };
      }
      return { connected: false };
    } catch {
      return { connected: false };
    }
  }

  async listAnkifyLeeches(): Promise<LeechList> {
    const result = await get(`${this.baseURL}ankify/leeches`);
    if (result?.connected === true && Array.isArray(result.leeches)) {
      return { connected: true, leeches: result.leeches };
    }
    return { connected: false };
  }

  async editAnkifyLeech(
    noteId: number,
    fields: Record<string, string>
  ): Promise<void> {
    const response = await patch(`${this.baseURL}ankify/leeches/${noteId}`, {
      fields,
    });
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      const error = new Error(
        body.message ?? 'Failed to edit card'
      ) as Error & {
        status?: number;
      };
      error.status = response.status;
      throw error;
    }
  }

  async deleteAnkifyLeech(noteId: number): Promise<void> {
    const response = await del(`${this.baseURL}ankify/leeches/${noteId}`);
    if (!response?.ok) {
      const error = new Error('Failed to delete card') as Error & {
        status?: number;
      };
      error.status = response?.status;
      throw error;
    }
  }

  async getAnkifyReviewQueue(deck: string): Promise<ReviewQueue> {
    try {
      const result = await get(
        `${this.baseURL}ankify/review-queue?deck=${encodeURIComponent(deck)}`,
        { redirect: false }
      );
      if (result?.connected === true && Array.isArray(result.cardIds)) {
        return { connected: true, cardIds: result.cardIds };
      }
      return { connected: false, reason: 'offline' };
    } catch (cause) {
      const status = (cause as { status?: number }).status;
      if (status === 503 || status === 0) {
        return { connected: false, reason: 'offline' };
      }
      return { connected: false, reason: 'error' };
    }
  }

  async getAnkifyReviewCard(cardId: number): Promise<ReviewCard> {
    try {
      const result = await get(
        `${this.baseURL}ankify/review-card?cardId=${cardId}`,
        { redirect: false }
      );
      if (result?.connected === true) {
        return { connected: true, card: result.card ?? null };
      }
      return { connected: false, reason: 'offline' };
    } catch (cause) {
      const status = (cause as { status?: number }).status;
      if (status === 503 || status === 0) {
        return { connected: false, reason: 'offline' };
      }
      return { connected: false, reason: 'error' };
    }
  }

  async gradeAnkifyReviewCard(cardId: number, ease: number): Promise<void> {
    const response = await post(`${this.baseURL}ankify/review-grade`, {
      cardId,
      ease,
    });
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      const error = new Error(
        body.message ?? 'Failed to grade card'
      ) as Error & {
        status?: number;
      };
      error.status = response.status;
      throw error;
    }
  }

  async returnAnkifyLeechToReview(noteId: number): Promise<void> {
    const response = await post(
      `${this.baseURL}ankify/leeches/${noteId}/return-to-review`,
      {}
    );
    if (!response.ok) {
      const body = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      const error = new Error(
        body.message ?? 'Failed to return card to review'
      ) as Error & {
        status?: number;
      };
      error.status = response.status;
      throw error;
    }
  }

  async listAnkifyNotionDatabases(): Promise<
    Array<{
      id: string;
      title: string;
      url: string | null;
      has_review_shape: boolean;
    }>
  > {
    const result = await get(`${this.baseURL}ankify/notion/databases`);
    return result ?? [];
  }

  async createAnkifyReviewTracker(input: {
    parentPageId: string;
    title?: string;
  }): Promise<{ id: string; url: string | null; title: string }> {
    const response = await post(`${this.baseURL}ankify/notion/databases`, {
      parent_page_id: input.parentPageId,
      title: input.title,
    });
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(error.message ?? 'Failed to create tracker database');
    }
    return response.json();
  }

  async exportAnkifyReviewData(input: {
    databaseId: string;
    dateRangeDays?: number;
  }): Promise<{
    exported: number;
    skipped: number;
    errors: ExportDayErrorCode[];
    totalDays: number;
  }> {
    const response = await post(`${this.baseURL}ankify/exports/review-data`, {
      database_id: input.databaseId,
      date_range_days: input.dateRangeDays,
    });
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      if (response.status === 422 && Array.isArray(error.missing)) {
        throw new TrackerSchemaError(
          error.message ?? 'Tracker is missing required columns',
          error.missing as string[]
        );
      }
      throw new Error(error.message ?? 'Failed to export review data');
    }
    return response.json();
  }

  async dispatchUploadToAnkify(uploadId: number): Promise<{
    deck_names: string[];
    created: number;
    updated: number;
    errors: AnkifySendErrorCode[];
    anki_web_sync: AnkiWebSyncStatus;
    anki_web_sync_error: AnkiWebSyncErrorCode | null;
  }> {
    const response = await post(`${this.baseURL}ankify/dispatch`, {
      upload_id: uploadId,
    });
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(error.message ?? 'Failed to dispatch upload');
    }
    return response.json();
  }

  async startImportToNotion(
    file: File,
    notionPageId?: string
  ): Promise<{ job_id: string }> {
    const formData = new FormData();
    formData.append('file', file);
    if (notionPageId != null && notionPageId.length > 0) {
      formData.append('parent_page_id', notionPageId);
    }

    const response = await fetch(`${this.baseURL}apkg/import`, {
      method: 'POST',
      credentials: 'include',
      body: formData,
    });

    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ message: response.statusText }));
      throw new Error(error.message ?? 'Failed to start import');
    }
    return response.json();
  }

  async getImportJobStatus(jobId: string): Promise<{
    status: string;
    progress: { total_notes: number; imported: number };
    status_text?: string;
    notion_page_url?: string;
    error?: string;
    truncated?: boolean;
  }> {
    return get(`${this.baseURL}apkg/import/${jobId}/status`);
  }

  async contactUs(
    name: string,
    email: string,
    message: string,
    files?: File[],
    website?: string
  ): Promise<void> {
    const form = new FormData();
    form.append('name', name);
    form.append('email', email);
    form.append('message', message);
    form.append('website', website ?? '');
    for (const file of files ?? []) {
      form.append('attachments', file);
    }
    const response = await fetch(`${this.baseURL}contact-us`, {
      method: 'POST',
      credentials: 'include',
      body: form,
    });
    if (!response.ok) {
      throw new Error('Failed to send message');
    }
  }

  async submitEmojiFeedback(
    rating: number,
    page: string,
    comment?: string,
    email?: string,
    context?: EmojiFeedbackContext
  ): Promise<EmojiFeedbackReceipt | null> {
    const response = await post(`${this.baseURL}emoji-feedback`, {
      rating,
      page,
      comment: comment ?? null,
      email: email ?? null,
      job_id: context?.jobId ?? null,
      upload_id: context?.uploadId ?? null,
      input_format: context?.inputFormat ?? null,
      file_format: context?.fileFormat ?? null,
      outcome: context?.outcome ?? null,
    });
    if (!response.ok) {
      throw new Error('Failed to submit feedback');
    }
    try {
      const body = (await response.json()) as Partial<EmojiFeedbackReceipt>;
      return typeof body.id === 'number' && typeof body.token === 'string'
        ? { id: body.id, token: body.token }
        : null;
    } catch {
      return null;
    }
  }

  async followUpEmojiFeedback(
    receipt: EmojiFeedbackReceipt,
    comment?: string,
    email?: string
  ): Promise<void> {
    const response = await patch(
      `${this.baseURL}emoji-feedback/${receipt.id}`,
      { token: receipt.token, comment: comment ?? null, email: email ?? null }
    );
    if (!response.ok) {
      throw new Error('Failed to submit feedback follow-up');
    }
  }

  async recordFeatureInterest(
    featureKey: string,
    comment?: string
  ): Promise<void> {
    const response = await post(`${this.baseURL}feature-interest`, {
      feature_key: featureKey,
      comment: comment ?? null,
    });
    if (!response.ok) {
      throw new Error('Failed to record interest');
    }
  }

  async listContactMessages(): Promise<ContactMessage[]> {
    return get(`${this.baseURL}ops/contact-messages`);
  }

  async acknowledgeContactMessage(
    id: number,
    isAcknowledged = true
  ): Promise<void> {
    const response = await fetch(
      `${this.baseURL}ops/contact-messages/${id}/acknowledge`,
      {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_acknowledged: isAcknowledged }),
      }
    );
    if (!response.ok) {
      throw new Error('Failed to acknowledge message');
    }
  }

  async getPitchEligibility(): Promise<PitchEligibility> {
    return get(`${this.baseURL}pitches/auto-sync`, { redirect: false });
  }

  async dismissPitch(placement: string): Promise<void> {
    await post(`${this.baseURL}pitches/dismiss`, { placement });
  }

  async getHeardAboutAsk(): Promise<boolean> {
    const response = await fetch(`${this.baseURL}users/me/heard-about`, {
      credentials: 'include',
    });
    if (!response.ok) return false;
    const result: { ask?: unknown } = await response.json();
    return result.ask === true;
  }

  async answerHeardAbout(source: string | null): Promise<void> {
    const response = await post(`${this.baseURL}users/me/heard-about`, {
      source,
    });
    if (!response.ok) {
      throw new Error('Failed to save the answer');
    }
  }

  async addHeardAboutDetail(detail: string): Promise<void> {
    const response = await patch(`${this.baseURL}users/me/heard-about`, {
      detail,
    });
    if (!response.ok) {
      throw new Error('Failed to save the answer');
    }
  }
}

export interface PitchEligibility {
  producerPrompt: boolean;
}

export interface DropboxUpload {
  id: number;
  bytes: number;
  name: string;
  created_at: string | null;
}

export interface GoogleDriveUpload {
  id: string;
  iconUrl: string;
  mimeType: string;
  name: string;
  sizeBytes: string | null;
  url: string;
  last_converted_at: string | null;
}

export interface DatabasePreviewMapping {
  frontField: string | null;
  backField: string | null;
  ambiguous: boolean;
}

export interface DatabasePreviewSample {
  id: string;
  values: Record<string, string>;
}

export interface DatabasePreviewResponse {
  title: string;
  url: string | null;
  columns: string[];
  mapping: DatabasePreviewMapping;
  samples: DatabasePreviewSample[];
  rowCount: number;
  hasMore: boolean;
}

export interface ContactMessage {
  id: number;
  name: string;
  email: string;
  message: string;
  attachments: string | null;
  is_acknowledged: boolean;
  created_at: string;
}
