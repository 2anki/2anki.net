import type { ConversionEngine } from '../../parser/conversionEngine';
import { CreditWindowReset } from './allowance';

export const AI_CREDITS_EXHAUSTED_WARNING_CODE = 'ai-credits-exhausted';

// Credits paid for part of a file and ran out before the rest: the deck holds
// the cards Claude made, so it was not "built without AI".
export const AI_CREDITS_PARTIAL_WARNING_CODE = 'ai-credits-partial';

// Credits paid for part of a file, but the rest waited for a hold longer than
// the ceiling allows: credits remain, so the notice says the file took too
// long rather than that they ran out.
export const AI_CREDITS_PARTIAL_SLOW_WARNING_CODE = 'ai-credits-partial-slow';

// The same, when balance reads or the calls themselves kept failing.
export const AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE =
  'ai-credits-partial-stopped';

export const AI_CREDITS_PARTIAL_STOPPED_WARNING_TEXT =
  'Converting stopped partway, so this deck covers only the first part of ' +
  'your file. Try again, or upload the later part as its own file.';

export const AI_CREDITS_PARTIAL_SLOW_WARNING_TEXT =
  'Converting this file took too long, so this deck covers only its first ' +
  'part. Try again, or upload the later part as its own file.';

// A gift-only upload that started while another conversion of the same
// account was drawing on the free AI credits gift: the gift still has
// credits, so the out-of-credits wording would be wrong.
export const AI_GIFT_BUSY_WARNING_CODE = 'ai-gift-busy';

export const AI_GIFT_BUSY_WARNING_TEXT =
  'Another conversion is using your free AI credits. This deck was made ' +
  'without Claude. Try again when the other one finishes.';

// The same for an upload paid with bought credits: another conversion of the
// account holds the marker, and the credits are still there.
export const AI_CREDITS_BUSY_WARNING_CODE = 'ai-credits-busy';

export const AI_CREDITS_BUSY_WARNING_TEXT =
  'Another conversion is using your AI credits. This deck was made without ' +
  'Claude. Try again when the other one finishes.';

export type AiCreditsWarningAudience = CreditWindowReset | 'signed-out-pass';

const AI_CREDITS_EXHAUSTED_WARNING_PLAN =
  "You're out of AI credits, so this deck was built without AI. A one-time " +
  'top-up adds enough for several more decks and stays good for 90 days. Or ' +
  "wait for your plan's credits to reset.";

const AI_CREDITS_EXHAUSTED_WARNING_PASS =
  "You're out of AI credits, so this deck was built without AI. A one-time " +
  'top-up adds enough for several more decks.';

const AI_CREDITS_EXHAUSTED_WARNING_SIGNED_OUT_PASS =
  "You're out of AI credits, so this deck was built without AI. Sign in to " +
  'add a one-time top-up for several more decks.';

// Up to one hold's worth of credits may remain, so the lead says too few
// were left to finish, not that none were.
const AI_CREDITS_PARTIAL_WARNING_LEAD =
  'You had too few AI credits left to finish, so this deck covers only part ' +
  'of your file.';

export function aiCreditsPartialWarningText(
  audience: AiCreditsWarningAudience | null
): string {
  if (audience === 'period' || audience === 'month') {
    return (
      `${AI_CREDITS_PARTIAL_WARNING_LEAD} A one-time top-up adds enough for ` +
      "several more decks and stays good for 90 days. Or wait for your plan's " +
      'credits to reset.'
    );
  }
  if (audience === 'signed-out-pass') {
    return `${AI_CREDITS_PARTIAL_WARNING_LEAD} Sign in to add a one-time top-up for several more decks.`;
  }
  return `${AI_CREDITS_PARTIAL_WARNING_LEAD} A one-time top-up adds enough for several more decks.`;
}

export function aiCreditsExhaustedWarningText(
  audience: AiCreditsWarningAudience | null
): string {
  if (audience === 'period' || audience === 'month') {
    return AI_CREDITS_EXHAUSTED_WARNING_PLAN;
  }
  if (audience === 'signed-out-pass') {
    return AI_CREDITS_EXHAUSTED_WARNING_SIGNED_OUT_PASS;
  }
  return AI_CREDITS_EXHAUSTED_WARNING_PASS;
}

export function includesAiCreditsWarning(
  warnings: string[] | undefined
): boolean {
  if (warnings == null) {
    return false;
  }
  return (
    warnings.includes(AI_CREDITS_EXHAUSTED_WARNING_CODE) ||
    warnings.includes(AI_CREDITS_PARTIAL_WARNING_CODE) ||
    warnings.includes(AI_CREDITS_PARTIAL_SLOW_WARNING_CODE) ||
    warnings.includes(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE)
  );
}

// A deck that holds part of what Claude would have made, as opposed to one
// built without AI.
export function includesPartialCreditsWarning(
  warnings: string[] | undefined
): boolean {
  return (
    warnings != null &&
    (warnings.includes(AI_CREDITS_PARTIAL_WARNING_CODE) ||
      warnings.includes(AI_CREDITS_PARTIAL_SLOW_WARNING_CODE) ||
      warnings.includes(AI_CREDITS_PARTIAL_STOPPED_WARNING_CODE))
  );
}

// With no account, only a Day Pass reaches AI, and that pass cannot hold a
// top-up until its holder signs in.
export async function aiCreditsWarningAudience(
  warnings: string[] | undefined,
  userId: number | null,
  readResets: (userId: number) => Promise<CreditWindowReset | null>
): Promise<AiCreditsWarningAudience | null> {
  if (!includesAiCreditsWarning(warnings)) {
    return null;
  }
  if (userId == null) {
    return 'signed-out-pass';
  }
  return readResets(userId);
}

export function builtWithoutAiOnSpentCredits(
  warnings: string[] | undefined,
  engines: (ConversionEngine | undefined)[]
): boolean {
  return (
    includesAiCreditsWarning(warnings) &&
    !engines.some((engine) => engine === 'claude')
  );
}
