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

export interface RevocableNotionGrant {
  grant: string;
  botId: string;
}

function logSkipped(
  owner: number,
  reason: NotionRevokeReason,
  cause: string
): void {
  console.info('[notion] upstream token revoke skipped', {
    owner,
    reason,
    cause,
  });
}

function logReadFailed(
  owner: number,
  reason: NotionRevokeReason,
  error: unknown
): void {
  console.warn('[notion] upstream token revoke skipped', {
    owner,
    reason,
    cause: 'read_failed',
    error: error instanceof Error ? error.name : 'unknown',
  });
}

export async function readRevocableNotionGrant(
  store: NotionGrantReader,
  owner: number,
  reason: NotionRevokeReason
): Promise<RevocableNotionGrant | null> {
  try {
    const connection = await store.getNotionData(owner);
    if (connection == null) {
      return null;
    }
    if (connection.bot_id == null) {
      logSkipped(owner, reason, 'no_bot_id');
      return null;
    }
    if (await store.isBotHeldByAnotherOwner(owner, connection.bot_id)) {
      logSkipped(owner, reason, 'connection_shared');
      return null;
    }
    const grant = await store.getNotionToken(String(owner));
    return grant == null ? null : { grant, botId: connection.bot_id };
  } catch (error) {
    logReadFailed(owner, reason, error);
    return null;
  }
}

async function heldByAnotherOwnerSinceRead(
  store: NotionGrantReader,
  revocable: RevocableNotionGrant,
  owner: number,
  reason: NotionRevokeReason
): Promise<boolean> {
  try {
    if (await store.isBotHeldByAnotherOwner(owner, revocable.botId)) {
      logSkipped(owner, reason, 'connection_shared');
      return true;
    }
    return false;
  } catch (error) {
    logReadFailed(owner, reason, error);
    return true;
  }
}

export async function revokeNotionGrant(
  store: NotionGrantReader,
  revocable: RevocableNotionGrant,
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
  if (await heldByAnotherOwnerSinceRead(store, revocable, owner, reason)) {
    return;
  }
  try {
    await instrumentedAxios.post(
      'notion',
      NOTION_REVOKE_URL,
      { token: revocable.grant },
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
