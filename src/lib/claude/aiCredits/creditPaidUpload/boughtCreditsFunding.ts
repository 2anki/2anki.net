import { AsyncLocalStorage } from 'node:async_hooks';

// Whether the Claude call running in this async context was admitted on
// bought credits. The spend guard opens the context when it admits such a
// call, and recordClaudeUsage marks the ai_usage_recorded event, so spend on
// uploads paid from bought credits reads apart from plan and gift spend.
const boughtFunding = new AsyncLocalStorage<true>();

export function runOnBoughtCredits<T>(run: () => Promise<T>): Promise<T> {
  return boughtFunding.run(true, run);
}

export function paidWithBoughtCredits(): boolean {
  return boughtFunding.getStore() === true;
}
