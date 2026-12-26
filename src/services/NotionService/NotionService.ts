import { NotionNotConnectedError } from '../../lib/notion/NotionNotConnectedError';
import { track } from '../events/track';

import { INotionRepository } from '../../data_layer/NotionRespository';
import instrumentedAxios from '../observability/instrumentedAxios';
import { summarizeOutboundError } from '../observability/summarizeOutboundError';
import type { IBlocksCacheRepository } from '../../data_layer/BlocksCacheRepository';
import {
  INotionTopLevelPagesRepository,
  NotionTopLevelPageRow,
} from '../../data_layer/NotionTopLevelPagesRepository';
import hashToken from '../../lib/misc/hashToken';
import unHashToken from '../../lib/misc/unHashToken';
import { NOTION_CONNECT_STATE_PREFIX } from '../../lib/auth/oauthState';
import NotionAPIWrapper from './NotionAPIWrapper';
import { nativeOAuthState } from './nativeOAuthState';
import { getNotionId } from './getNotionId';
import {
  getTopLevelPagesCache,
  invalidateTopLevelPagesForOwner,
  setTopLevelPagesCache,
} from './topLevelPagesCache';
import { releaseRefresh, tryClaimRefresh } from './topLevelPagesRefreshGate';
import {
  readRevocableNotionGrant,
  revokeNotionGrant,
} from './revokeNotionGrant';

export interface NotionLinkInfo {
  link: string;
  isConnected: boolean;
  workspace: string | null;
}

export const NOTION_WEB_CONNECT_START_PATH = '/api/notion/connect/init';

export const NOTION_WEB_PAGE_PATH = '/notion';

export const TOP_LEVEL_PAGES_STALE_AFTER_MS = 5 * 60 * 1000;

interface TopLevelPagesResult {
  results: Array<{
    id: string;
    object: 'page' | 'database';
    url: string | null;
    icon: unknown;
    title: string;
    parent: { type: string };
  }>;
}

export class NotionService {
  clientId: string;

  clientSecret: string;

  redirectURI: string;

  constructor(
    private readonly notionRepository: INotionRepository,
    private readonly topLevelPagesRepository?: INotionTopLevelPagesRepository,
    private readonly blocksCacheRepository?: IBlocksCacheRepository
  ) {
    this.clientId = process.env.NOTION_CLIENT_ID!;
    this.clientSecret = process.env.NOTION_CLIENT_SECRET!;
    this.redirectURI = process.env.NOTION_REDIRECT_URI!;
  }

  getNotionAuthorizationLink(clientId: string, state?: string) {
    const params = new URLSearchParams({
      owner: 'user',
      client_id: clientId,
      response_type: 'code',
      redirect_uri: this.redirectURI,
    });
    if (state) {
      params.set('state', state);
    }
    return `https://api.notion.com/v1/oauth/authorize?${params.toString()}`;
  }

  // Absolute on the callback host so the state cookie lands where Notion
  // returns, and so a caller that is not the web app can still open it.
  webConnectStartLink(): string {
    if (!this.redirectURI) {
      return NOTION_WEB_CONNECT_START_PATH;
    }
    return new URL(NOTION_WEB_CONNECT_START_PATH, this.redirectURI).toString();
  }

  webNotionPageLink(): string {
    if (!this.redirectURI) {
      return NOTION_WEB_PAGE_PATH;
    }
    return new URL(NOTION_WEB_PAGE_PATH, this.redirectURI).toString();
  }

  webConnectAuthorizationLink(nonce: string): string | null {
    if (!this.clientId || !this.redirectURI) {
      return null;
    }
    return this.getNotionAuthorizationLink(
      this.clientId,
      `${NOTION_CONNECT_STATE_PREFIX}${nonce}`
    );
  }

  nativeConnectAuthorizationLink(stateSecret: string): string | null {
    if (!this.clientId || !this.redirectURI) {
      return null;
    }
    return this.getNotionAuthorizationLink(
      this.clientId,
      nativeOAuthState(stateSecret)
    );
  }

  isValidUUID(id: string | undefined | null) {
    if (!id) {
      return false;
    }

    const regex =
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
    return regex.exec(id);
  }

  // A token Notion already rejected is as good as none: every call with it
  // fails, so callers get the reconnect answer instead of another 401.
  getNotionAPI = async (owner: string): Promise<NotionAPIWrapper> => {
    const data = await this.notionRepository.getNotionData(owner);
    if (data?.invalidated_at != null) {
      throw new NotionNotConnectedError();
    }
    const token = await this.notionRepository.getNotionToken(owner);
    if (!token) {
      throw new NotionNotConnectedError();
    }
    return new NotionAPIWrapper(token, owner, this.blocksCacheRepository);
  };

  tryGetNotionAPI = async (owner: string): Promise<NotionAPIWrapper | null> => {
    const token = await this.notionRepository.getNotionToken(owner);
    if (!token) {
      return null;
    }
    return new NotionAPIWrapper(token, owner, this.blocksCacheRepository);
  };

  async getNotionDatabaseBlock(id: string, owner: string) {
    let cleanId = id.replace(/-/g, '');

    if (cleanId.includes('/')) {
      cleanId = getNotionId(id) ?? cleanId;
    }

    const client = await this.getNotionAPI(owner);

    return client.getDatabase(cleanId);
  }

  async search(query: string, owner: string) {
    const client = await this.getNotionAPI(owner);
    return client.search(query);
  }

  async searchTopLevelPages(
    query: string,
    owner: string | number,
    opts: { maxResults?: number; maxPages?: number } = {}
  ): Promise<TopLevelPagesResult> {
    const ownerId = typeof owner === 'number' ? owner : Number(owner);
    const normalisedQuery = query.trim();

    const cached = getTopLevelPagesCache<TopLevelPagesResult>(
      ownerId,
      normalisedQuery
    );
    if (cached) return cached;

    if (normalisedQuery === '' && this.topLevelPagesRepository) {
      const tier2 = await this.tier2Read(ownerId);
      if (tier2) {
        setTopLevelPagesCache(ownerId, normalisedQuery, tier2);
        return tier2;
      }
    }

    const client = await this.getNotionAPI(String(owner));
    const live = await client.searchTopLevelPages(query, opts);

    setTopLevelPagesCache(ownerId, normalisedQuery, live);

    if (normalisedQuery === '' && this.topLevelPagesRepository) {
      try {
        await this.topLevelPagesRepository.replaceForOwnerIfTokenStillValid(
          ownerId,
          live.results.map((r) => toRow(ownerId, r))
        );
      } catch (error) {
        console.error('[notion] tier2 cold-fill failed', error);
      }
    }

    return live;
  }

  private async tier2Read(owner: number): Promise<TopLevelPagesResult | null> {
    if (!this.topLevelPagesRepository) return null;
    const rows = await this.topLevelPagesRepository.getByOwner(owner);
    if (rows.length === 0) return null;

    const newest = Math.max(
      ...rows.map((r) => new Date(r.cached_at).getTime())
    );
    const isStale = Date.now() - newest > TOP_LEVEL_PAGES_STALE_AFTER_MS;

    if (isStale) {
      this.scheduleBackgroundRefresh(owner);
    }

    return {
      results: rows.map((r) => ({
        id: r.notion_page_id,
        object: 'page' as const,
        url: r.url,
        icon: r.icon,
        title: r.title,
        parent: { type: r.parent_type },
      })),
    };
  }

  private scheduleBackgroundRefresh(owner: number): void {
    if (!tryClaimRefresh(owner)) return;
    void this.runRefresh(owner).finally(() => releaseRefresh(owner));
  }

  private async runRefresh(owner: number): Promise<void> {
    if (!this.topLevelPagesRepository) return;
    try {
      const client = await this.tryGetNotionAPI(String(owner));
      if (!client) return;
      const live = await client.searchTopLevelPages('');
      const wrote =
        await this.topLevelPagesRepository.replaceForOwnerIfTokenStillValid(
          owner,
          live.results.map((r) => toRow(owner, r))
        );
      if (wrote) {
        invalidateTopLevelPagesForOwner(owner);
      }
    } catch (error) {
      console.error('[notion] tier2 refresh failed', error);
    }
  }

  refreshTopLevelPagesCache(owner: number): Promise<void> {
    return new Promise((resolve) => {
      if (!tryClaimRefresh(owner)) {
        resolve();
        return;
      }
      this.runRefresh(owner).finally(() => {
        releaseRefresh(owner);
        resolve();
      });
    });
  }

  async connectToNotion(authorizationCode: string, owner: number) {
    const accessData = await this.getAccessData(authorizationCode.toString());
    await this.saveConnection(owner, accessData);
  }

  // The native app's callback has no session to trust, so the grant waits,
  // encrypted the way notion_tokens.token is, until the app that started the
  // connect proves itself and saveSealedGrant links it to that account.
  async exchangeForSealedGrant(authorizationCode: string): Promise<string> {
    const accessData = await this.getAccessData(authorizationCode);
    return hashToken(JSON.stringify(accessData));
  }

  async saveSealedGrant(owner: number, sealedGrant: string): Promise<void> {
    await this.saveConnection(owner, openSealedGrant(sealedGrant));
  }

  private async saveConnection(
    owner: number,
    accessData: { [key: string]: string }
  ) {
    await this.notionRepository.saveNotionToken(owner, accessData, hashToken);
    track('notion_connected', { userId: owner });
    invalidateTopLevelPagesForOwner(owner);
    if (this.topLevelPagesRepository) {
      try {
        await this.topLevelPagesRepository.deleteByOwner(owner);
      } catch (error) {
        console.error('[notion] tier2 connect cleanup failed', error);
      }
      void this.refreshTopLevelPagesCache(owner).catch((error) => {
        console.error('[notion] connect-time pre-warm failed', error);
      });
    }
  }

  async getNotionLinkInfo(owner: number): Promise<NotionLinkInfo> {
    const notionData = await this.notionRepository.getNotionData(owner);
    const link = this.webConnectStartLink();

    if (!notionData) {
      return {
        link,
        isConnected: false,
        workspace: null,
      };
    }

    const tokenValid = !!notionData.token && notionData.invalidated_at == null;
    return {
      link,
      isConnected: tokenValid,
      workspace: notionData.workspace_name,
    };
  }

  getAccessData(code: string): Promise<{ [key: string]: string }> {
    const uri = this.redirectURI;
    const id = this.clientId;
    const secret = this.clientSecret;

    if (!uri || !id || !secret) {
      throw new Error('Notion Connection Handler not configured');
    }

    return new Promise((resolve, reject) => {
      const url = 'https://api.notion.com/v1/oauth/token';
      const data = {
        grant_type: 'authorization_code',
        code,
        redirect_uri: uri,
      };
      const options = {
        auth: {
          username: id,
          password: secret,
        },
        headers: { 'Content-Type': 'application/json' },
      };

      instrumentedAxios
        .post<{ access_token?: string }>('notion', url, data, options)
        .then((res) => {
          if (res.data.access_token) {
            resolve(res.data as { [key: string]: string });
          }
        })
        .catch((err) => {
          console.error(
            '[notion] token exchange failed',
            summarizeOutboundError(err)
          );
          reject(err);
        });
    });
  }

  markTokenInvalid(owner: number): Promise<void> {
    return this.notionRepository.markTokenInvalid(owner);
  }

  purgeBlockCache(owner: number) {
    return this.notionRepository.deleteBlocksByOwner(owner);
  }

  getClientId() {
    return this.clientId;
  }

  async disconnect(owner: number) {
    const revocableGrant = await readRevocableNotionGrant(
      this.notionRepository,
      owner,
      'disconnect'
    );
    invalidateTopLevelPagesForOwner(owner);
    if (this.topLevelPagesRepository) {
      try {
        await this.topLevelPagesRepository.deleteByOwner(owner);
      } catch (error) {
        console.error('[notion] tier2 disconnect cleanup failed', error);
      }
    }
    const deletion = await this.notionRepository.deleteNotionData(owner);
    if (revocableGrant != null) {
      await revokeNotionGrant(
        this.notionRepository,
        revocableGrant,
        owner,
        'disconnect'
      );
    }
    return deletion;
  }
}

function openSealedGrant(sealedGrant: string): { [key: string]: string } {
  let accessData: unknown;
  try {
    accessData = JSON.parse(unHashToken(sealedGrant));
  } catch {
    throw new Error('Pending Notion grant could not be read');
  }
  if (
    accessData == null ||
    typeof accessData !== 'object' ||
    typeof (accessData as { access_token?: unknown }).access_token !== 'string'
  ) {
    throw new Error('Pending Notion grant could not be read');
  }
  return accessData as { [key: string]: string };
}

function toRow(
  owner: number,
  page: {
    id: string;
    title: string;
    icon: unknown;
    url: string | null;
    parent: { type: string };
  }
): NotionTopLevelPageRow {
  return {
    owner,
    notion_page_id: page.id,
    title: page.title,
    icon: page.icon ?? null,
    url: page.url,
    parent_type: page.parent.type,
    last_edited_time: null,
    cached_at: new Date(),
  };
}
