import { get } from './api';

export type AiCreditsReset = 'period' | 'pass' | 'month';

// What bought credits mean for an account with no plan: 'ready' pays for the
// next upload, 'converting' would once its running conversion ends, 'tooFew'
// is fewer than one Claude call holds.
export type BoughtCreditsState = 'ready' | 'converting' | 'tooFew';

const BOUGHT_CREDITS_STATES = new Set(['ready', 'converting', 'tooFew']);

export interface AiCreditsResponse {
  credits: number;
  used: number;
  allowance: number;
  usable: boolean;
  boughtCreditsPayUploads?: boolean;
  boughtCredits?: BoughtCreditsState | null;
  windowEnd: string | null;
  resets: AiCreditsReset;
}

export const getAiCredits = async (): Promise<AiCreditsResponse | null> => {
  try {
    const data = await get('/api/ai/credits');
    if (
      data &&
      typeof data.credits === 'number' &&
      typeof data.allowance === 'number'
    ) {
      return {
        ...data,
        usable: data.usable === true,
        boughtCreditsPayUploads: data.boughtCreditsPayUploads === true,
        boughtCredits: BOUGHT_CREDITS_STATES.has(data.boughtCredits)
          ? data.boughtCredits
          : null,
      } as AiCreditsResponse;
    }
    return null;
  } catch {
    return null;
  }
};
