import {
  buildGiftBalance,
  giftIsActive,
} from '../../../lib/claude/aiCredits/gift/giftBalance';
import {
  AI_GIFT_CLAIMS_CLOSE_AT,
  AI_GIFT_CREDITS_EXPIRE_BY,
  AI_GIFT_CREDITS_PER_CLAIM,
  AI_GIFT_MAX_CLAIMS_PER_IP,
  AI_GIFT_VALID_DAYS,
  giftBudgetHasRoom,
  giftClaimsOpen,
} from '../../../lib/claude/aiCredits/gift/giftTerms';
import { creditMarkerHeld } from '../../../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';
import {
  accountChoiceAllowsClaude,
  claudeCardsByDefault,
} from '../../../lib/upload/claudeCardsDefault';
import { giftWouldPayForUpload } from '../../../lib/claude/aiCredits/gift/giftPaysForUpload';
import { readAiBudgetStatus } from '../../../lib/claude/aiSpendGuard';
import CardOption from '../../../lib/parser/Settings/CardOption';
import { pagePairsSuppressesAi } from '../../../infrastracture/adapters/fileConversion/pagePairsSuppressesAi';
import type { AiGiftDeps } from './aiGiftDeps';

interface GiftTermsStatus {
  validDays: number;
  endsAt: Date;
}

// hasCredits: this account holds gift credits or can get them (an account
// with no grant has the whole amount until its first gift-paid upload makes
// one). A paying account never has it: its plan pays first and it is not
// offered a grant; one it already holds still shows as claimed credits.
// nextUploadUsesCredits: the next upload can run on them now (no gift
// conversion is running; the month's cards play no part). switchOnByDefault:
// where the upload card's switch starts, from that and the account's own
// recorded Claude choice.
// hadGift (closed only): this account's own grant has ended. There is one
// grant per account, so the page can say why no new one is coming.
export type AiGiftStatus =
  | { state: 'closed'; feedbackDue: boolean; hadGift?: true }
  | (GiftTermsStatus &
      Partial<NextUploadAnswers> & {
        state: 'open';
        credits: number;
        hasCredits: boolean;
        claimsCloseAt: Date;
        feedbackDue: false;
      })
  | { state: 'full'; feedbackDue: false }
  | (GiftTermsStatus &
      NextUploadAnswers & {
        state: 'claimed';
        credits: number;
        hasCredits: boolean;
        expiresAt: Date;
        firstUsed: boolean;
        feedbackDue: boolean;
        inUse: boolean;
      });

const TERMS: GiftTermsStatus = {
  validDays: AI_GIFT_VALID_DAYS,
  endsAt: AI_GIFT_CREDITS_EXPIRE_BY,
};

const CLOSED: AiGiftStatus = { state: 'closed', feedbackDue: false };

interface NextUploadAnswers {
  claudeDefaultForPdf: boolean | null;
  aiBudgetAvailable: boolean | null;
  storedPdfSkipsClaude: boolean | null;
  monthlyCardsLeft: number | null;
  nextUploadUsesCredits: boolean | null;
  switchOnByDefault: boolean | null;
}

const UNKNOWN_NEXT_UPLOAD: NextUploadAnswers = {
  claudeDefaultForPdf: null,
  aiBudgetAvailable: null,
  storedPdfSkipsClaude: null,
  monthlyCardsLeft: null,
  nextUploadUsesCredits: null,
  switchOnByDefault: null,
};

// The conversion's own reasons a PDF never reaches Claude, read from the
// account's saved options: page pairs, and PDF processing switched off (the
// PDF is then not converted at all).
function storedOptionsSkipClaude(stored: Record<string, unknown>): boolean {
  const settings = new CardOption(stored as Record<string, string>);
  return (
    settings.processPDFs === false ||
    pagePairsSuppressesAi(settings, [{ name: PROBE_PDF }])
  );
}

const PROBE_PDF = 'notes.pdf';

function storedOptionsRecord(stored: unknown): Record<string, unknown> {
  if (stored == null || typeof stored !== 'object' || Array.isArray(stored)) {
    return {};
  }
  return stored as Record<string, unknown>;
}

export class GetAiGiftStatusUseCase {
  constructor(private readonly deps: AiGiftDeps) {}

  // What a web PDF upload by this account would get right now, answered by
  // the functions the upload itself calls: the Claude default rule (with the
  // gift as what pays for an account with no plan) and the budget check in
  // the wallet that upload would use. An account with no plan and no grant
  // yet has the whole amount, which its first upload makes into a grant. A
  // failed read answers unknown, which the page shows as nothing promised.
  // The default rule gives an account the gift pays for the same answer for
  // every input Claude cards read, so the PDF answer stands for all of them.
  private async nextUploadAnswers(
    userId: number,
    paying: boolean,
    grantHeld: boolean,
    hasCredits: boolean
  ): Promise<NextUploadAnswers> {
    const readers = this.deps.claudeDefault;
    if (readers == null) return UNKNOWN_NEXT_UPLOAD;
    try {
      const monthlyCardsLeft = await readers.remainingMonthlyCards(userId);
      const stored = await readers.storedCardOptions(userId);
      const claudeDefaultForPdf = await claudeCardsByDefault(
        {
          ownerId: userId,
          paying,
          entry: 'web',
          fileNames: [PROBE_PDF],
          options: storedOptionsRecord(stored),
          storedOptions: stored,
          giftPays: () =>
            giftWouldPayForUpload(userId, { gift: readers.giftReaders }),
        },
        readers
      );
      const aiBudgetAvailable =
        !paying && !grantHeld
          ? true
          : !(
              await readAiBudgetStatus(
                paying ? { userId } : { userId, aiGift: 'only' },
                readers.budgetDeps
              )
            ).exhausted;
      const nextUploadUsesCredits = hasCredits && !creditMarkerHeld(userId);
      const switchOnByDefault =
        nextUploadUsesCredits &&
        (await accountChoiceAllowsClaude(userId, stored, readers));
      return {
        claudeDefaultForPdf,
        aiBudgetAvailable,
        nextUploadUsesCredits,
        switchOnByDefault,
        storedPdfSkipsClaude: storedOptionsSkipClaude(
          storedOptionsRecord(stored)
        ),
        monthlyCardsLeft,
      };
    } catch (error) {
      console.warn('[ai-gift] next upload read failed', error);
      return UNKNOWN_NEXT_UPLOAD;
    }
  }

  private async networkHasRoom(
    ipHash: string | null,
    now: Date
  ): Promise<boolean> {
    if (ipHash == null) return true;
    const grants = await this.deps.networkGrantCount(ipHash, now);
    return grants < AI_GIFT_MAX_CLAIMS_PER_IP;
  }

  // A grant is made at the account's first upload the gift pays for, so an
  // account with none is shown the whole amount while the gift is open, the
  // total has room and its network is under the daily limit. A paying account
  // without a grant is not offered one: its plan pays for its AI.
  async execute(
    userId: number | null,
    paying: boolean,
    ipHash: string | null = null
  ): Promise<AiGiftStatus> {
    if (!(await this.deps.isEnabled())) {
      return CLOSED;
    }
    const now = this.deps.now();
    if (userId != null) {
      const grant = await this.deps.gifts.findGrant(userId);
      if (grant != null) {
        const spendUsd = await this.deps.gifts.giftCostSince(
          grant.id,
          userId,
          grant.claimedAt
        );
        const feedbackDue = spendUsd > 0 && grant.feedbackAnsweredAt == null;
        if (giftIsActive(grant, now)) {
          const credits = buildGiftBalance(grant, spendUsd).credits;
          const inUse = creditMarkerHeld(userId, now.getTime());
          return {
            ...TERMS,
            state: 'claimed',
            credits,
            hasCredits: credits > 0 && !paying,
            expiresAt: grant.expiresAt,
            firstUsed: grant.firstUsedAt != null,
            feedbackDue,
            inUse,
            ...(await this.nextUploadAnswers(
              userId,
              paying,
              true,
              credits > 0 && !paying
            )),
          };
        }
        return { state: 'closed', feedbackDue, hadGift: true };
      }
    }
    // A paying account, a signed-out pass holder included, pays for its AI
    // through its plan or pass and is not offered a grant.
    if (paying) {
      return CLOSED;
    }
    // A throwaway-email account gets what a signed-out visitor gets, and a
    // signed-out visitor holds no credits; the grant itself refuses it too.
    if (
      userId != null &&
      (await this.deps.gifts.accountHasDisposableEmail(userId))
    ) {
      return CLOSED;
    }
    if (!giftClaimsOpen(now)) {
      return CLOSED;
    }
    const exposure = await this.deps.exposureCredits(now);
    // A signed-out visitor on a network that used its grants would sign up
    // to nothing, so the offer is withheld there too (the count is cached).
    if (
      !giftBudgetHasRoom(exposure) ||
      !(await this.networkHasRoom(ipHash, now))
    ) {
      return { state: 'full', feedbackDue: false };
    }
    const open = {
      ...TERMS,
      state: 'open' as const,
      credits: AI_GIFT_CREDITS_PER_CLAIM,
      claimsCloseAt: AI_GIFT_CLAIMS_CLOSE_AT,
      feedbackDue: false as const,
    };
    if (userId == null) {
      return { ...open, hasCredits: false };
    }
    return {
      ...open,
      hasCredits: true,
      ...(await this.nextUploadAnswers(userId, false, false, true)),
    };
  }
}
