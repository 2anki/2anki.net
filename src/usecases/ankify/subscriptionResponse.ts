import type {
  AnkifyNotionSubscription,
  NotionObjectType,
} from '../../entities/ankify';
import { NOTION_RECONNECT_NEEDED } from '../../lib/ankify/notionReconnectNeeded';
import {
  ANKI_CLIENT_RESTARTING_MESSAGE,
  ANKI_CLIENT_RESTART_FAILED_MESSAGE,
} from '../../lib/ankify/offlineBackoff';
import { ANKI_OFFLINE_SKIP_MESSAGE } from './SyncNotionPageToRacUseCase';

export const ANKIFY_SYNC_FAILED = 'sync_failed';

const CLIENT_SAFE_LAST_ERRORS: ReadonlySet<string> = new Set([
  NOTION_RECONNECT_NEEDED,
  ANKI_OFFLINE_SKIP_MESSAGE,
  ANKI_CLIENT_RESTARTING_MESSAGE,
  ANKI_CLIENT_RESTART_FAILED_MESSAGE,
]);

export interface AnkifySubscriptionResponse {
  id: number;
  owner: number;
  ankify_client_id: number;
  notion_page_id: string;
  notion_page_title: string | null;
  notion_page_url: string | null;
  notion_page_icon: string | null;
  target_deck: string | null;
  notion_object_type: NotionObjectType | null;
  enabled: boolean;
  last_polled_at: Date | null;
  last_synced_at: Date | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
}

export const clientSafeLastError = (
  lastError: string | null
): string | null => {
  if (lastError == null) {
    return null;
  }
  return CLIENT_SAFE_LAST_ERRORS.has(lastError)
    ? lastError
    : ANKIFY_SYNC_FAILED;
};

export const toSubscriptionResponse = (
  subscription: AnkifyNotionSubscription
): AnkifySubscriptionResponse => ({
  id: subscription.id,
  owner: subscription.owner,
  ankify_client_id: subscription.ankify_client_id,
  notion_page_id: subscription.notion_page_id,
  notion_page_title: subscription.notion_page_title,
  notion_page_url: subscription.notion_page_url,
  notion_page_icon: subscription.notion_page_icon,
  target_deck: subscription.target_deck,
  notion_object_type: subscription.notion_object_type ?? null,
  enabled: subscription.enabled,
  last_polled_at: subscription.last_polled_at,
  last_synced_at: subscription.last_synced_at,
  last_error: clientSafeLastError(subscription.last_error),
  created_at: subscription.created_at,
  updated_at: subscription.updated_at,
});
