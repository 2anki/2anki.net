import { isUploadPage, type UploadPage } from '../analytics/uploadEntry';

// The router state the upload card hands to the upload form: the files the
// person chose, from the convert step whether Claude makes the cards, and the
// page the files were given on.
export const GIFT_HANDOFF_STATE_KEY = 'giftHandoff';

// The request field that says the Claude choice came from the person's own
// gift switch or offer: only such an upload may make a first gift grant.
export const GIFT_SWITCH_FIELD = 'ai-gift-switch';

export interface GiftHandoff {
  files: File[];
  claude: boolean | null;
  from?: UploadPage;
}

export function giftHandoffState(handoff: GiftHandoff) {
  return { [GIFT_HANDOFF_STATE_KEY]: handoff };
}

export function readGiftHandoff(state: unknown): GiftHandoff | null {
  if (state == null || typeof state !== 'object') return null;
  const value = (state as Record<string, unknown>)[GIFT_HANDOFF_STATE_KEY];
  if (value == null || typeof value !== 'object') return null;
  const { files, claude, from } = value as Record<string, unknown>;
  if (!Array.isArray(files)) return null;
  const kept = files.filter((file): file is File => file instanceof File);
  if (kept.length === 0) return null;
  return {
    files: kept,
    claude: typeof claude === 'boolean' ? claude : null,
    ...(isUploadPage(from) ? { from } : {}),
  };
}
