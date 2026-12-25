import type {
  AiCreditBalanceReaders,
  GrantCreditsLeft,
} from '../../lib/claude/aiCredits/balance';
import { CREDIT_UNIT_USD } from '../../lib/claude/aiCredits/balance';

export interface PhotoTermsAccount {
  photosThisMonth: number;
  disposableEmail: boolean;
  flagReadFails: boolean;
  boughtCredits: number;
  creditsSpent: number;
  creditReadFails: boolean;
  ankifyComp: boolean;
  boughtCreditReads: number;
}

export function freshPhotoTermsAccount(): PhotoTermsAccount {
  return {
    photosThisMonth: 0,
    disposableEmail: false,
    flagReadFails: false,
    boughtCredits: 0,
    creditsSpent: 0,
    creditReadFails: false,
    ankifyComp: false,
    boughtCreditReads: 0,
  };
}

export class DatabaseUnavailableError extends Error {
  constructor() {
    super('connection refused to 10.0.0.1 for user secret');
    this.name = 'DatabaseUnavailableError';
  }
}

const WINDOW = {
  windowStart: new Date('2026-12-01T00:00:00Z'),
  windowEnd: new Date('2027-12-01T00:00:00Z'),
};

function packsLeft(account: PhotoTermsAccount): GrantCreditsLeft[] {
  if (account.boughtCredits <= 0) return [];
  return [
    {
      id: 1,
      expiresAt: WINDOW.windowEnd,
      creditsLeft: account.boughtCredits - account.creditsSpent,
    },
  ];
}

export function fakeCreditReaders(
  account: PhotoTermsAccount
): AiCreditBalanceReaders {
  return {
    getPlanInputs: async () => {
      if (account.creditReadFails) throw new DatabaseUnavailableError();
      return {
        passes: [],
        subscriptions: [],
        patreon: false,
        ankifyAccess: account.ankifyComp,
      };
    },
    sumActiveCredits: async () => account.boughtCredits,
    sumActivePurchasedCredits: async () => {
      account.boughtCreditReads += 1;
      return account.boughtCredits;
    },
    activeGrantsLeft: async () => packsLeft(account),
    activePurchasedGrantsLeft: async () => {
      account.boughtCreditReads += 1;
      return packsLeft(account);
    },
    activeGrantWindow: async () => WINDOW,
    userCostSince: async () => account.creditsSpent * CREDIT_UNIT_USD,
    userCostSplitSince: async () => ({ costUsd: 0, boughtCredits: 0 }),
  };
}

export async function readCardUsage(account: PhotoTermsAccount) {
  if (account.flagReadFails) throw new DatabaseUnavailableError();
  return {
    cards_used: 0,
    month_started_at: null,
    disposable_email: account.disposableEmail,
  };
}
