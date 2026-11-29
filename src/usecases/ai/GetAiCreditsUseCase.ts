import {
  computeAiCreditBalance,
  purchasedCreditsOnly,
  AiCreditBalance,
  AiCreditBalanceReaders,
} from '../../lib/claude/aiCredits/balance';
import { CreditWindowReset } from '../../lib/claude/aiCredits/allowance';
import { boughtCreditsCover } from '../../lib/claude/aiCredits/creditPaidUpload/boughtCredits';
import { creditMarkerHeld } from '../../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';

export { createAiCreditReaders } from '../../data_layer/createAiCreditReaders';

// What bought credits mean for an account with no plan: 'ready' pays for the
// next upload's Claude cards, 'converting' would once the account's own
// running conversion ends, 'tooFew' is fewer credits than one call holds.
export type BoughtCreditsState = 'ready' | 'converting' | 'tooFew';

export interface AiCreditsResponse {
  credits: number;
  used: number;
  allowance: number;
  usable: boolean;
  // null for a paying account, an account with a plan allowance, or one with
  // no bought credits left.
  boughtCredits: BoughtCreditsState | null;
  boughtCreditsPayUploads: boolean;
  windowEnd: string | null;
  resets: CreditWindowReset;
}

export class GetAiCreditsUseCase {
  constructor(private readonly readers: AiCreditBalanceReaders) {}

  async execute(
    userId: number,
    now: Date = new Date(),
    caller: { paying?: boolean } = {}
  ): Promise<AiCreditsResponse> {
    const balance = await computeAiCreditBalance(userId, now, this.readers);
    if (balance == null) {
      return {
        credits: 0,
        used: 0,
        allowance: 0,
        usable: false,
        boughtCredits: null,
        boughtCreditsPayUploads: false,
        windowEnd: null,
        resets: 'month',
      };
    }
    const bought = await this.boughtCreditsState(
      userId,
      now,
      balance,
      caller.paying === true
    );
    return {
      credits: balance.credits,
      used: balance.spent,
      allowance: balance.allowance,
      usable: balance.allowance > 0,
      boughtCredits: bought,
      boughtCreditsPayUploads: bought === 'ready',
      windowEnd:
        balance.windowEnd != null ? balance.windowEnd.toISOString() : null,
      resets: balance.resets,
    };
  }

  // Read the way the upload's own admission reads it: purchased grants only.
  private async boughtCreditsState(
    userId: number,
    now: Date,
    balance: AiCreditBalance,
    paying: boolean
  ): Promise<BoughtCreditsState | null> {
    if (paying || balance.allowance > 0) return null;
    const purchased = await computeAiCreditBalance(
      userId,
      now,
      purchasedCreditsOnly(this.readers)
    );
    if (purchased == null || purchased.credits <= 0) return null;
    if (!boughtCreditsCover(purchased)) return 'tooFew';
    return creditMarkerHeld(userId, now.getTime()) ? 'converting' : 'ready';
  }
}
