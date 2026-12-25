import type { INotionRepository } from '../../data_layer/NotionRespository';
import instrumentedAxios from '../observability/instrumentedAxios';
import { summarizeOutboundError } from '../observability/summarizeOutboundError';

export const NOTION_REVOKE_URL = 'https://api.notion.com/v1/oauth/revoke';

const NOTION_REVOKE_TIMEOUT_MS = 5000;

export type NotionRevokeReason = 'disconnect' | 'account_deletion';

export type NotionGrantReader = Pick<
  INotionRepository,
  'getNotionData' | 'getNotionToken' | 'isBotHeldByAnotherOwner'
>;

export async function readRevocableNotionGrant(
  store: NotionGrantReader,
  owner: number,
  reason: NotionRevokeReason
): Promise<string | null> {
  try {
    const connection = await store.getNotionData(owner);
    if (connection == null) {
      return null;
    }
    if (connection.bot_id == null) {
      console.info('[notion] upstream token revoke skipped', {
        owner,
        reason,
        cause: 'no_bot_id',
      });
      return null;
    }
    if (await store.isBotHeldByAnotherOwner(owner, connection.bot_id)) {
      console.info('[notion] upstream token revoke skipped', {
        owner,
        reason,
        cause: 'connection_shared',
      });
      return null;
    }
    return await store.getNotionToken(String(owner));
  } catch (error) {
    console.warn('[notion] upstream token revoke skipped', {
      owner,
      reason,
      cause: 'read_failed',
      error: error instanceof Error ? error.name : 'unknown',
    });
    return null;
  }
}

export async function revokeNotionGrant(
  grant: string,
  owner: number,
  reason: NotionRevokeReason
): Promise<void> {
  const clientId = process.env.NOTION_CLIENT_ID;
  const clientSecret = process.env.NOTION_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.warn('[notion] upstream token revoke skipped', {
      owner,
      reason,
      cause: 'not_configured',
    });
    return;
  }
  try {
    await instrumentedAxios.post(
      'notion',
      NOTION_REVOKE_URL,
      { token: grant },
      {
        auth: { username: clientId, password: clientSecret },
        headers: {
          'Content-Type': 'application/json',
          'Notion-Version': '2022-06-28',
        },
        timeout: NOTION_REVOKE_TIMEOUT_MS,
      }
    );
    console.info('[notion] token revoked upstream', { owner, reason });
  } catch (error) {
    console.warn('[notion] upstream token revoke failed', {
      owner,
      reason,
      ...summarizeOutboundError(error),
    });
  }
}
