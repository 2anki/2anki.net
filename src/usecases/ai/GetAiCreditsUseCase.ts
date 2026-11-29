import {
  computeAiCreditBalance,
  AiCreditBalanceReaders,
} from '../../lib/claude/aiCredits/balance';
import { CreditWindowReset } from '../../lib/claude/aiCredits/allowance';
import { boughtCreditsCover } from '../../lib/claude/aiCredits/creditPaidUpload/boughtCredits';
import { creditMarkerHeld } from '../../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';

export { createAiCreditReaders } from '../../data_layer/createAiCreditReaders';

export interface AiCreditsResponse {
  credits: number;
  used: number;
  allowance: number;
  usable: boolean;
  // Bought credits pay for the next upload's Claude cards: an account with no
  // plan whose credits cover a whole hold, with no other conversion of its own
  // holding the marker. What the upload page reads to offer Claude.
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
        boughtCreditsPayUploads: false,
        windowEnd: null,
        resets: 'month',
      };
    }
    return {
      credits: balance.credits,
      used: balance.spent,
      allowance: balance.allowance,
      usable: balance.allowance > 0,
      boughtCreditsPayUploads:
        caller.paying !== true &&
        boughtCreditsCover(balance) &&
        !creditMarkerHeld(userId, now.getTime()),
      windowEnd:
        balance.windowEnd != null ? balance.windowEnd.toISOString() : null,
      resets: balance.resets,
    };
  }
}
