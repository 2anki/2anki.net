import type Users from '@server/data_layer/public/Users';
import {
  currentAiProviderId,
  type AiProvidersSession,
} from '../aiProvider/aiProviders';
import { getStoredPassToken } from '../anonymousPass';
import {
  forgetSessionAiProvider,
  noteSessionAiProvider,
} from '../data_layer/aiConsent';
import { syncHeldBackAiChoice } from '../data_layer/userPreferencesSync';
import {
  forgetLastDeck,
  loadLastDeckOfThisSession,
  reportLastDeckGoneAtSignIn,
} from '../upload/lastDeck';
import { get } from './api';
import { get2ankiApi } from './get2ankiApi';

interface GetUserLocalsResponse {
  locals: {
    owner: number;
    patreon: boolean;
    subscriber: boolean;
    subscriptionInfo: {
      active: boolean;
      email: string;
      linked_email: string;
    };
    passExpiresAt?: string | null;
    passKind?: '24h' | '7d' | '120d' | 'unlimited' | null;
    semesterRenewalOpen?: boolean;
    semesterRenewalNeedsConfirmedEmail?: boolean;
    planSource?: 'stripe' | 'apple' | 'lifetime' | null;
  };
  linked_email: string;
  user?: Pick<Users, 'id' | 'name' | 'email' | 'patreon'> & {
    ankify_welcome_seen?: boolean;
    email_verified?: boolean;
    signup_country?: string | null;
    chat_consent_at?: string | null;
    chat_consent_provider?: string | null;
    created_at?: string | null;
    onboarded_at?: string | null;
    disposable_email?: boolean;
  };
  features?: {
    kiUI: boolean;
    ops?: boolean;
    limitWallPassFirst?: boolean;
    firstDeckGuide?: boolean;
  };
  autoSyncActive?: boolean;
  freePrintAvailable?: boolean | null;
  claudeCardsByDefault?: boolean;
  aiProviders?: AiProvidersSession | null;
  pending_email_change?: {
    new_email: string;
    requested_at: string;
  } | null;
}

let lastDeckMove: Promise<void> | null = null;
let lastDeckMoveFailed = false;

const SETTLED_CLAIM_STATUSES = new Set([200, 400, 404]);
const NO_LONGER_KEPT = 404;

function claimSettled(status: number): boolean {
  return SETTLED_CLAIM_STATUSES.has(status);
}

// A deck built while signed out is kept on the server for a day. Once the
// visitor has an account it moves into My decks; a failed move keeps the
// record so the next page load tries again within that day, without a retry
// on every refetch of the locals. A copy the server no longer holds is named
// so the page can ask for the file again. Only the browser session that made
// the deck can move it.
async function moveLastDeckToAccount(): Promise<void> {
  const deck = await loadLastDeckOfThisSession();
  if (deck == null) return;
  const status = await get2ankiApi().claimRecoveryDeck(
    deck.recoveryToken,
    deck.deckName
  );
  if (claimSettled(status)) {
    await forgetLastDeck();
    if (status === NO_LONGER_KEPT) reportLastDeckGoneAtSignIn(deck.deckName);
  } else {
    lastDeckMoveFailed = true;
  }
}

export function resetLastDeckMoveForTests(): void {
  lastDeckMove = null;
  lastDeckMoveFailed = false;
}

// A pass bought before signing up moves to the account on the first signed-in
// read. X-Pass-Claim, not X-Pass-Token: the server ignores it without an
// account, so a page view never starts the pass clock.
export const getUserLocals = async (): Promise<GetUserLocalsResponse> => {
  const passToken = getStoredPassToken();
  const locals: GetUserLocalsResponse = await get(
    `${get2ankiApi().baseURL}users/debug/locals`,
    {
      redirect: true,
      headers: passToken == null ? undefined : { 'X-Pass-Claim': passToken },
    }
  );
  if (locals?.user?.id != null && !lastDeckMoveFailed) {
    lastDeckMove ??= moveLastDeckToAccount().finally(() => {
      lastDeckMove = null;
    });
  }
  if (locals?.user?.id != null && locals.aiProviders == null) {
    forgetSessionAiProvider();
  } else {
    noteSessionAiProvider(currentAiProviderId(locals?.aiProviders));
    syncHeldBackAiChoice();
  }
  return locals;
};
