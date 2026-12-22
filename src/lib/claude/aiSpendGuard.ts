import { track } from '../../services/events/track';
import { withServerMarker } from '../events/serverEventProps';
import { HttpCodedError } from '../errors/HttpCodedError';
import {
  AiUsageMetricsRepository,
  type IAiSpendReader,
  type IAnonymousPassSpendReader,
} from '../../data_layer/AiUsageMetricsRepository';
import { getDatabase } from '../../data_layer';
import { createAiCreditReaders } from '../../data_layer/createAiCreditReaders';
import { createAnonymousPassCreditReaders } from '../../data_layer/createAnonymousPassCreditReaders';
import { getDefaultEmailService } from '../../services/EmailService/EmailService';
import { SUPPORT_CC_ADDRESS } from '../constants';
import {
  computeAiCreditBalance,
  purchasedCreditsOnly,
  AiCreditBalance,
} from './aiCredits/balance';
import { getEventsSink } from '../../services/events/eventsSinkInstance';
import { computeAnonymousPassBalance } from './aiCredits/anonymousPassBalance';
import {
  RESERVED_CREDITS_PER_INFLIGHT_CALL,
  releaseInflightCredits,
  releaseInflightCreditsForPass,
  releaseInflightGiftCredits,
  reserveInflightCredits,
  reserveInflightCreditsForPass,
  reserveInflightGiftCredits,
  reservedCreditsFor,
  reservedCreditsForPass,
  reservedGiftCreditsFor,
} from './aiCredits/inflightReservations';
import {
  computeAiGiftBalance,
  type AiGiftBalance,
  type AiGiftMode,
} from './aiCredits/gift/giftBalance';
import { runOnGiftCredits } from './aiCredits/gift/giftFunding';
import {
  BOUGHT_CREDITS_RESERVED_PER_CALL,
  boughtCreditsCover,
} from './aiCredits/creditPaidUpload/boughtCredits';
import { runOnBoughtCredits } from './aiCredits/creditPaidUpload/boughtCreditsFunding';
import { AsyncLocalStorage } from 'node:async_hooks';
import { conversionWasCancelled } from './conversionCancel';
import {
  AI_GIFT_RESERVED_CREDITS_PER_CALL,
  giftExpiresAfterFirstUse,
} from './aiCredits/gift/giftTerms';
import {
  createAiGiftReaders,
  markAiGiftFirstUse,
} from '../../data_layer/createAiGiftReaders';

// A user crossing $25 in 30 days costs more than triple the subscription
// price — worth a human look, not enforcement. Kept as an ops signal; part 2's
// credit packs are the only realistic way to reach it now that plan allowances
// cap ordinary spend.
export const AI_SPEND_ALERT_THRESHOLD_USD = 25;

const DAY_MS = 24 * 60 * 60 * 1000;
const ALERT_WINDOW_MS = 30 * DAY_MS;
const ALERT_DEDUP_MS = 7 * DAY_MS;

const ALERT_EVENT = 'ai_spend_alert_sent';
const EXHAUSTED_EVENT = 'ai_credits_exhausted';

export class AiCreditsExhaustedError extends HttpCodedError {
  constructor() {
    super(
      "You're out of AI credits. They come back when your allowance resets.",
      402,
      'ai_credits_exhausted'
    );
  }
}

// A cancelled job stops where a credit trip stops: no further calls, and the
// cards already made are carried out as salvage, so it reuses that path.
export class ConversionCancelledError extends AiCreditsExhaustedError {
  constructor() {
    super();
    this.message = 'The conversion was cancelled.';
  }
}

// Who a metered call bills against: a signed-in user, or an anonymous pass
// holder identified by their pass row. A bare number stays shorthand for a user
// so the signed-in call sites read unchanged.
export type AiSpendSubject =
  | number
  | null
  | undefined
  | {
      userId?: number | null;
      anonymousPassId?: number | null;
      aiGift?: AiGiftMode | null;
      boughtCredits?: boolean;
    };

// boughtCredits: an upload conversion of an account with no plan whose Claude
// calls are paid from credits it bought (after the gift, when both are
// present). It fails closed, holds the larger per-call reservation and needs
// a whole hold of credits left, since a fixed-price pack has no account
// revenue behind any overshoot.
interface NormalizedSubject {
  kind: 'user' | 'pass' | 'none';
  userId: number;
  anonymousPassId: number;
  aiGift: AiGiftMode | null;
  boughtCredits: boolean;
}

const NO_SUBJECT: NormalizedSubject = {
  kind: 'none',
  userId: 0,
  anonymousPassId: 0,
  aiGift: null,
  boughtCredits: false,
};

function normalizeSubject(subject: AiSpendSubject): NormalizedSubject {
  if (subject == null) {
    return NO_SUBJECT;
  }
  if (typeof subject === 'number') {
    return { ...NO_SUBJECT, kind: 'user', userId: subject };
  }
  if (subject.userId != null) {
    return {
      ...NO_SUBJECT,
      kind: 'user',
      userId: subject.userId,
      aiGift: subject.aiGift ?? null,
      boughtCredits: subject.boughtCredits === true,
    };
  }
  if (subject.anonymousPassId != null) {
    return {
      ...NO_SUBJECT,
      kind: 'pass',
      anonymousPassId: subject.anonymousPassId,
    };
  }
  return NO_SUBJECT;
}

export interface AiBudgetDeps {
  computeBalance: (
    userId: number,
    now: Date
  ) => Promise<AiCreditBalance | null>;
  computeAnonymousPassBalance?: (
    anonymousPassId: number,
    now: Date
  ) => Promise<AiCreditBalance | null>;
  computeGiftBalance?: (
    userId: number,
    now: Date
  ) => Promise<AiGiftBalance | null>;
  // The balance bought credits pay from: the same pooled reading, with only
  // grants that are purchases (`pack`, `apple`) counted.
  computeBoughtBalance?: (
    userId: number,
    now: Date
  ) => Promise<AiCreditBalance | null>;
  // Waits for usage rows still being written, so a balance read after a call
  // finished includes what it cost.
  settleRecordedSpend?: () => Promise<void>;
  markGiftFirstUse?: (
    giftId: number,
    at: Date,
    expiresAt: Date
  ) => Promise<boolean>;
  reader: IAiSpendReader;
  passReader?: IAnonymousPassSpendReader;
  sendAlert: (subject: string, body: string) => Promise<void>;
  now?: () => Date;
}

export interface AiBudgetStatus {
  exhausted: boolean;
  balance: AiCreditBalance | null;
}

function defaultDeps(): AiBudgetDeps {
  const database = getDatabase();
  const readers = createAiCreditReaders(database);
  const passReaders = createAnonymousPassCreditReaders(database);
  const usage = new AiUsageMetricsRepository(database);
  const gifts = createAiGiftReaders(database);
  return {
    computeBalance: (userId: number, now: Date) =>
      computeAiCreditBalance(userId, now, readers),
    computeGiftBalance: (userId: number, now: Date) =>
      computeAiGiftBalance(userId, now, gifts),
    computeBoughtBalance: (userId: number, now: Date) =>
      computeAiCreditBalance(userId, now, purchasedCreditsOnly(readers)),
    settleRecordedSpend: () => getEventsSink().flushDurable(),
    markGiftFirstUse: (giftId: number, at: Date, expiresAt: Date) =>
      markAiGiftFirstUse(database, giftId, at, expiresAt),
    computeAnonymousPassBalance: (anonymousPassId: number, now: Date) =>
      computeAnonymousPassBalance(anonymousPassId, now, passReaders),
    reader: usage,
    passReader: usage,
    sendAlert: (subject: string, body: string) =>
      getDefaultEmailService().sendAiSpendAlertEmail(
        SUPPORT_CC_ADDRESS,
        subject,
        body
      ),
  };
}

// The allowance window each subject last recorded the exhausted event in. The
// ledger read below is asynchronous and the events sink writes in batches, so
// when a 100-page PDF fans out and every per-page guard observes the same spent
// balance within the same tick, all of them read a count of zero and all of
// them fire: one user produced 102 events in 0.3s on 2026-10-15. Claiming the
// window synchronously here, before the first ledger read, is what makes the
// per-window promise hold inside one process; the ledger still dedupes across
// processes and restarts. Keyed by the window's start day, not its instant,
// because the rolling-30-day fallback derives a fresh start on every call.
// Users and anonymous passes keep separate maps so a pass id never masks a
// user id with the same number.
const claimedExhaustedWindows = new Map<number, number>();
const claimedExhaustedPassWindows = new Map<number, number>();

// The watch alert has the same race: `ai_spend_alert_sent` goes through the
// buffered sink, so guards for one subject that fan out together (a long PDF's
// pages, concurrent chunks) all read zero sent alerts and each emails. A
// subject is claimed before its first read: pending while a check runs, sent
// once it alerts, released when it does not alert or a read fails. A pending
// claim older than ALERT_PENDING_STALE_MS is taken over, so a read that never
// settles cannot silence the subject until a restart. Keys carry the subject
// kind, so a pass never masks a user with the same id. Each worker thread has
// its own map; the ledger still dedupes across threads and processes.
const ALERT_PENDING_STALE_MS = 5 * 60 * 1000;
const alertClaims = new Map<
  string,
  { state: 'pending' | 'sent'; at: number }
>();

function alertClaimHeld(claimKey: string, now: Date): boolean {
  const claim = alertClaims.get(claimKey);
  if (claim == null) return false;
  const age = now.getTime() - claim.at;
  return claim.state === 'pending'
    ? age < ALERT_PENDING_STALE_MS
    : age < ALERT_DEDUP_MS;
}

export function resetAiSpendClaims(): void {
  claimedExhaustedWindows.clear();
  claimedExhaustedPassWindows.clear();
  alertClaims.clear();
  creditLines.clear();
  creditPaidStops.clear();
  planHoldLines.clear();
}

// A call paid with credits (the gift or bought credits) that finds the
// recorded balance covering a hold, but every hold already taken by calls
// still running, waits in line for one of them to finish instead of being
// refused. One call per account reads the balance at a time: a call arriving
// while a read is in flight, or while others wait, joins the line, and the
// reader wakes the next waiter once it has taken its hold. A release wakes the
// next waiter only when no read is in flight (a reader sees the release and
// reads again), so balance reads stay about one per call however fast calls
// finish or fail. A waiter that finds the recorded balance below a hold
// refuses itself and the waiters of its kind behind it, so the line never
// stalls. Keyed by account, since the gift and bought credits of one account
// share the line.
//
// The ceiling catches a stuck call, not a long document: a waiter stops only
// when no hold of its account has been released for this long. A conversion
// holds one of the pool's upload-lane children while its calls run and wait,
// so a call that never settles cannot hold the child for longer than this
// after the last progress. A conversion call typically takes about a minute
// and a half, several minutes at the slow end.
export const CREDIT_HOLD_WAIT_MAX_MS = 5 * 60 * 1000;

// 'read': read the balance and take a hold if it covers one. 'refused': a
// call of the same kind just found the recorded balance below a hold (spend
// only grows while calls run) or the reads kept failing, so this one stops
// too, without a read.
type HoldWake = 'read' | 'refused';

interface HoldWaiter {
  kind: string;
  wake: (verdict: HoldWake) => void;
}

interface CreditLine {
  waiters: HoldWaiter[];
  reading: boolean;
  releases: number;
  lastProgressAt: number;
  members: number;
  failedReads: number;
  running: number;
  attemptsSinceSuccess: number;
  stopped: boolean;
}

// Why a credit-paid job stopped although credits remained: 'took_too_long'
// when no hold was released for the whole ceiling, 'stopped' when balance
// reads or the calls themselves kept failing.
export type CreditPaidStop = 'took_too_long' | 'stopped';

// A plan account in an outage tries one wave of calls, the holds its
// allowance covers at once (300 credits at 10 a call: 30), and its other
// chunks are refused. A credit-paid line waits instead of refusing, so it
// stops on the same count: after 30 calls in a row have run without one
// succeeding, it admits no more and refuses the rest of the line.
export const CREDIT_LINE_MAX_ATTEMPTS_WITHOUT_SUCCESS = 30;

// Only accounts with a credit-paid call in flight are tracked; the entry goes
// when the last one ends, so a long-lived process keeps nothing per account.
const creditLines = new Map<number, CreditLine>();
const creditPaidStops = new Map<number, CreditPaidStop>();

function joinCreditLine(userId: number): CreditLine {
  const existing = creditLines.get(userId);
  const line = existing ?? {
    waiters: [],
    reading: false,
    releases: 0,
    lastProgressAt: Date.now(),
    members: 0,
    failedReads: 0,
    running: 0,
    attemptsSinceSuccess: 0,
    stopped: false,
  };
  line.members += 1;
  creditLines.set(userId, line);
  return line;
}

function leaveCreditLine(userId: number, line: CreditLine): void {
  line.members -= 1;
  if (
    line.members <= 0 &&
    line.waiters.length === 0 &&
    !line.reading &&
    line.running === 0
  ) {
    if (creditLines.get(userId) === line) creditLines.delete(userId);
  }
}

function wakeNextHoldWaiter(line: CreditLine): void {
  line.waiters.shift()?.wake('read');
}

// A refusal passes down the line: every waiter of the same kind at the front
// is refused with it, and the first of another kind is woken to read for
// itself, so the line never stalls and never re-reads a balance it knows.
function refuseHoldWaiters(line: CreditLine, kind: string): void {
  while (line.waiters.length > 0) {
    const next = line.waiters.shift()!;
    if (next.kind === kind) {
      next.wake('refused');
    } else {
      next.wake('read');
      return;
    }
  }
}

function holdWaiterKind(subject: NormalizedSubject): string {
  return `${subject.aiGift ?? 'none'}:${subject.boughtCredits ? 'bought' : 'none'}`;
}

function noteHoldReleased(userId: number): void {
  const line = creditLines.get(userId);
  if (line == null) return;
  line.releases += 1;
  line.lastProgressAt = Date.now();
  if (!line.reading) wakeNextHoldWaiter(line);
}

// Resolves when the waiter is woken, or with 'timeout' once no hold of the
// account has been released for the whole ceiling; progress pushes it back.
function waitInLineForHold(
  line: CreditLine,
  kind: string,
  position: 'front' | 'back'
): Promise<HoldWake | 'timeout'> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waiter: HoldWaiter = {
      kind,
      wake: (verdict) => {
        if (timer != null) clearTimeout(timer);
        resolve(verdict);
      },
    };
    const arm = () => {
      const left = line.lastProgressAt + CREDIT_HOLD_WAIT_MAX_MS - Date.now();
      if (left > 0) {
        timer = setTimeout(arm, left);
        timer.unref?.();
        return;
      }
      const at = line.waiters.indexOf(waiter);
      if (at >= 0) line.waiters.splice(at, 1);
      resolve('timeout');
    };
    if (position === 'front') line.waiters.unshift(waiter);
    else line.waiters.push(waiter);
    arm();
  });
}

// Why a credit-paid call of this account stopped although credits remained,
// since the last time this was asked, so the upload's notice is true; null
// when nothing stopped it but its credits.
export function takeCreditPaidStop(
  userId: number | null
): CreditPaidStop | null {
  if (userId == null) return null;
  const stop = creditPaidStops.get(userId) ?? null;
  creditPaidStops.delete(userId);
  return stop;
}

function noteCreditPaidStop(userId: number, stop: CreditPaidStop): void {
  if (!creditPaidStops.has(userId)) creditPaidStops.set(userId, stop);
}

// Stops the line for good: the waiters of every kind are refused, and so is
// every later arrival, until the account's line ends.
function stopCreditLine(line: CreditLine, userId: number): void {
  line.stopped = true;
  noteCreditPaidStop(userId, 'stopped');
  while (line.waiters.length > 0) {
    line.waiters.shift()!.wake('refused');
  }
}

// Plan and pass calls that found credits left but every hold taken, waiting
// for a running call of the same account or pass to release one. A release
// wakes one waiter, which reads the balance again; a woken waiter that leaves
// without a hold wakes the next. Only subjects with a call in the guard are
// tracked; the entry goes when the last one leaves.
interface PlanHoldLine {
  waiters: Array<() => void>;
  releases: number;
  lastProgressAt: number;
  members: number;
  running: number;
  attemptsSinceSuccess: number;
}

// A chunk, page or file of a document waits as long as the account keeps
// releasing holds, so a long document converts as far as its credits go. Any
// other call (a chat reply, a photo, a note type) answers a person waiting on
// a request, so it waits at most CREDIT_HOLD_WAIT_MAX_MS in all, however many
// document parts are ahead of it.
//
// A document also counts its own calls since its last success, so it stops on
// the one-wave count however its parts arrive: four at a time or one by one,
// each part comes fresh to a line that ends whenever none is in it. A new
// document starts its own count.
interface DocumentAttempts {
  attemptsSinceSuccess: number;
}

const documentParts = new AsyncLocalStorage<DocumentAttempts>();

export function runAsDocumentPart<T>(run: () => Promise<T>): Promise<T> {
  const attempts = documentParts.getStore() ?? { attemptsSinceSuccess: 0 };
  return documentParts.run(attempts, run);
}

function isDocumentPart(): boolean {
  return documentParts.getStore() != null;
}

const planHoldLines = new Map<string, PlanHoldLine>();

function planHoldKey(subject: NormalizedSubject): string {
  return subject.kind === 'pass'
    ? `pass:${subject.anonymousPassId}`
    : `user:${subject.userId}`;
}

function joinPlanHoldLine(key: string): PlanHoldLine {
  const line = planHoldLines.get(key) ?? {
    waiters: [],
    releases: 0,
    lastProgressAt: Date.now(),
    members: 0,
    running: 0,
    attemptsSinceSuccess: 0,
  };
  line.members += 1;
  planHoldLines.set(key, line);
  return line;
}

function leavePlanHoldLine(key: string, line: PlanHoldLine): void {
  line.members -= 1;
  if (line.members <= 0 && line.waiters.length === 0) {
    if (planHoldLines.get(key) === line) planHoldLines.delete(key);
  }
}

function wakeNextPlanWaiter(line: PlanHoldLine): void {
  line.waiters.shift()?.();
}

function notePlanHoldReleased(subject: NormalizedSubject): void {
  if (subject.kind === 'none') return;
  const line = planHoldLines.get(planHoldKey(subject));
  if (line == null) return;
  line.releases += 1;
  line.lastProgressAt = Date.now();
  wakeNextPlanWaiter(line);
}

// Waiting needs a call still running to release a hold: the check and the
// enqueue run in one synchronous step, so that release cannot be missed.
function mayWaitForPlanHold(
  status: AiBudgetStatus,
  subject: NormalizedSubject,
  line: PlanHoldLine,
  document: DocumentAttempts | undefined
): boolean {
  return (
    status.balance != null &&
    status.balance.credits > 0 &&
    reservedForSubject(subject) > 0 &&
    (!planCallsInOutage(line, document) || line.running > 0)
  );
}

function reachedOneWave(attempts: { attemptsSinceSuccess: number }): boolean {
  return (
    attempts.attemptsSinceSuccess >= CREDIT_LINE_MAX_ATTEMPTS_WITHOUT_SUCCESS
  );
}

function planCallsInOutage(
  line: PlanHoldLine,
  document: DocumentAttempts | undefined
): boolean {
  return reachedOneWave(line) || (document != null && reachedOneWave(document));
}

type PlanWaitEnd = (line: PlanHoldLine) => number;

// A document part stops once no hold was released for the ceiling, counted
// from its own arrival at the latest; any other call stops once it has waited
// the ceiling in all. Read when the call joins, in the caller's context.
function planWaitEndFor(joinedAt: number): PlanWaitEnd {
  if (isDocumentPart()) {
    return (line) =>
      Math.max(line.lastProgressAt, joinedAt) + CREDIT_HOLD_WAIT_MAX_MS;
  }
  return () => joinedAt + CREDIT_HOLD_WAIT_MAX_MS;
}

function waitForPlanHold(
  line: PlanHoldLine,
  position: 'front' | 'back',
  waitEndsAt: PlanWaitEnd
): Promise<'woken' | 'timeout'> {
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waiter = () => {
      if (timer != null) clearTimeout(timer);
      resolve('woken');
    };
    const arm = () => {
      const left = waitEndsAt(line) - Date.now();
      if (left > 0) {
        timer = setTimeout(arm, left);
        timer.unref?.();
        return;
      }
      const at = line.waiters.indexOf(waiter);
      if (at >= 0) line.waiters.splice(at, 1);
      resolve('timeout');
    };
    if (position === 'front') line.waiters.unshift(waiter);
    else line.waiters.push(waiter);
    arm();
  });
}

export function planHoldWaitersFor(subject: AiSpendSubject): number {
  const normalized = normalizeSubject(subject);
  if (normalized.kind === 'none') return 0;
  return planHoldLines.get(planHoldKey(normalized))?.waiters.length ?? 0;
}

export function creditHoldWaitersFor(userId: number): number {
  return creditLines.get(userId)?.waiters.length ?? 0;
}

export function creditLinesTracked(): number {
  return creditLines.size;
}

async function settleRecordedSpend(deps: AiBudgetDeps): Promise<void> {
  try {
    await deps.settleRecordedSpend?.();
  } catch (error) {
    console.error('[ai-credits] waiting for usage writes failed', error);
  }
}

const windowClaimKey = (windowStart: Date): number =>
  Math.floor(windowStart.getTime() / DAY_MS);

function fireExhaustedOnceKeyed(
  claimedMap: Map<number, number>,
  id: number,
  windowStart: Date,
  countSince: (windowStart: Date) => Promise<number>,
  emit: () => void
): void {
  const windowKey = windowClaimKey(windowStart);
  if (claimedMap.get(id) === windowKey) {
    return;
  }
  claimedMap.set(id, windowKey);
  void countSince(windowStart)
    .then((already) => {
      if (already === 0) {
        emit();
      }
    })
    .catch((error) => {
      if (claimedMap.get(id) === windowKey) {
        claimedMap.delete(id);
      }
      console.error('[ai-credits] exhausted-event dedup failed', error);
    });
}

// Fires the exhausted event at most once per allowance window. Detached and
// deduped by the ledger so any observer of a ≤ 0 balance — the pre-check, the
// per-chunk guard, the per-page guard — records exactly one event per window.
function fireExhaustedOnce(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  windowStart: Date
): void {
  if (subject.kind === 'user') {
    const userId = subject.userId;
    fireExhaustedOnceKeyed(
      claimedExhaustedWindows,
      userId,
      windowStart,
      (ws) => deps.reader.eventCountSince(EXHAUSTED_EVENT, userId, ws),
      () => track(EXHAUSTED_EVENT, { userId, props: withServerMarker({}) })
    );
    return;
  }
  if (subject.kind === 'pass') {
    const passReader = deps.passReader;
    if (passReader == null) {
      return;
    }
    const anonymousPassId = subject.anonymousPassId;
    fireExhaustedOnceKeyed(
      claimedExhaustedPassWindows,
      anonymousPassId,
      windowStart,
      (ws) =>
        passReader.anonymousPassEventCountSince(
          EXHAUSTED_EVENT,
          anonymousPassId,
          ws
        ),
      () =>
        track(EXHAUSTED_EVENT, { anonymousPassId, props: withServerMarker({}) })
    );
  }
}

function balanceForSubject(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  now: Date
): Promise<AiCreditBalance | null> {
  if (subject.kind === 'user' && subject.boughtCredits) {
    return (
      deps.computeBoughtBalance?.(subject.userId, now) ?? Promise.resolve(null)
    );
  }
  if (subject.kind === 'user') {
    return deps.computeBalance(subject.userId, now);
  }
  if (subject.kind === 'pass') {
    return (
      deps.computeAnonymousPassBalance?.(subject.anonymousPassId, now) ??
      Promise.resolve(null)
    );
  }
  return Promise.resolve(null);
}

async function budgetStatusFor(
  subject: NormalizedSubject,
  deps: AiBudgetDeps
): Promise<AiBudgetStatus> {
  const status = await readBudgetStatusFor(subject, deps);
  if (
    status.exhausted &&
    status.balance != null &&
    status.balance.credits <= 0
  ) {
    fireExhaustedOnce(deps, subject, status.balance.windowStart);
  }
  return status;
}

async function readBudgetStatusFor(
  subject: NormalizedSubject,
  deps: AiBudgetDeps
): Promise<AiBudgetStatus> {
  if (subject.kind === 'none') {
    return { exhausted: false, balance: null };
  }
  // A signed-in user fails OPEN: a metrics outage never blocks a paying
  // conversion, and the isPaying gate still bounds who reaches AI. An anonymous
  // pass holder fails CLOSED: with no account to fall back on, an unresolvable
  // balance (unknown, expired, non-metered, or allowance-less pass) or a reader
  // error must not hand out unmetered AI — it stops and the conversion uses the
  // standard parser. Bought credits fail closed the same way.
  const exhaustedOnNoBalance = subject.kind === 'pass' || subject.boughtCredits;
  try {
    const now = deps.now?.() ?? new Date();
    const balance = await balanceForSubject(deps, subject, now);
    if (balance == null) {
      return { exhausted: exhaustedOnNoBalance, balance: null };
    }
    if (subject.boughtCredits && !boughtCreditsCover(balance)) {
      return { exhausted: true, balance };
    }
    // Boundary matches the number the user sees: the rounded `credits`, not
    // `rawCredits`, so "0 AI credits left" and "out of credits" always agree.
    if (balance.credits <= 0) {
      return { exhausted: true, balance };
    }
    return { exhausted: false, balance };
  } catch (error) {
    console.error(
      `[ai-credits] balance read failed, failing ${exhaustedOnNoBalance ? 'closed' : 'open'}`,
      error
    );
    return { exhausted: exhaustedOnNoBalance, balance: null };
  }
}

// Reads the caller's credit balance and, when it is spent, records the
// exhausted event once per window. This is the single place the event fires;
// the badge read (computeAiCreditBalance) never does. A signed-in user fails
// open (a metrics outage never blocks a paying conversion); an anonymous pass
// fails closed (no balance means no AI).
export function getAiBudgetStatus(
  subject: AiSpendSubject,
  deps?: AiBudgetDeps
): Promise<AiBudgetStatus> {
  return budgetStatusOf(subject, deps, budgetStatusFor);
}

// The same answer as getAiBudgetStatus with no event recorded, for a page that
// shows what an upload would get rather than one that is about to spend.
export function readAiBudgetStatus(
  subject: AiSpendSubject,
  deps?: AiBudgetDeps
): Promise<AiBudgetStatus> {
  return budgetStatusOf(subject, deps, readBudgetStatusFor);
}

async function budgetStatusOf(
  subject: AiSpendSubject,
  deps: AiBudgetDeps | undefined,
  statusFor: (
    subject: NormalizedSubject,
    deps: AiBudgetDeps
  ) => Promise<AiBudgetStatus>
): Promise<AiBudgetStatus> {
  const normalized = normalizeSubject(subject);
  if (normalized.kind === 'none') {
    return { exhausted: false, balance: null };
  }
  let resolved: AiBudgetDeps;
  try {
    resolved = deps ?? defaultDeps();
  } catch (error) {
    // Pass and gift-only fail closed, user fails open (see budgetStatusFor).
    console.error('[ai-credits] guard init failed', error);
    return { exhausted: failsClosed(normalized), balance: null };
  }
  const now = resolved.now?.() ?? new Date();
  if (normalized.aiGift === 'only') {
    const gift = await giftBalanceFor(resolved, normalized, now);
    const giftPays = gift != null && gift.credits > 0;
    if (giftPays || !normalized.boughtCredits) {
      return { exhausted: !giftPays, balance: null };
    }
  }
  const status = await statusFor(normalized, resolved);
  if (status.exhausted && normalized.aiGift === 'fallback') {
    const gift = await giftBalanceFor(resolved, normalized, now);
    if (gift != null && gift.credits > 0) {
      return { exhausted: false, balance: status.balance };
    }
  }
  return status;
}

function failsClosed(subject: NormalizedSubject): boolean {
  return (
    subject.kind === 'pass' ||
    subject.aiGift === 'only' ||
    subject.boughtCredits
  );
}

// Bought credits are drawn only once the gift's recorded balance is spent,
// never while gift credits are merely held by calls still running, so the free
// credits always go first.
function spillsToBoughtCredits(
  subject: NormalizedSubject,
  gift: AiGiftBalance | null
): boolean {
  return subject.boughtCredits && (gift == null || gift.credits <= 0);
}

// The gift is read only for a call that asked for it. A read error means no
// gift: a paying account then answers exactly as it did before the gift, and
// a gift-only account is stopped (fails closed), since it has nothing else.
async function giftBalanceFor(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  now: Date
): Promise<AiGiftBalance | null> {
  if (
    subject.kind !== 'user' ||
    subject.aiGift == null ||
    deps.computeGiftBalance == null
  ) {
    return null;
  }
  try {
    return await deps.computeGiftBalance(subject.userId, now);
  } catch (error) {
    console.error('[ai-credits] gift balance read failed', error);
    return null;
  }
}

function giftHasHeadroom(gift: AiGiftBalance | null): gift is AiGiftBalance {
  return gift != null && gift.credits - reservedGiftCreditsFor(gift.giftId) > 0;
}

// A grant's seven days start at its first charged AI call: recordClaudeUsage
// reports the charge, so an attempt that never reaches the model starts
// nothing. Only one write finds the grant unused, so the clock starts and
// ai_gift_first_use is recorded once per account, however many calls of the
// first conversion run together. A failed write leaves the grant on the
// gift's own end, never longer.
async function startGiftClock(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  gift: AiGiftBalance,
  now: Date
): Promise<void> {
  if (gift.firstUsedAt != null || deps.markGiftFirstUse == null) return;
  try {
    const started = await deps.markGiftFirstUse(
      gift.giftId,
      now,
      giftExpiresAfterFirstUse(now)
    );
    if (!started) return;
    track('ai_gift_first_use', {
      userId: subject.userId,
      props: withServerMarker({ gift_id: gift.giftId, mode: subject.aiGift }),
    });
  } catch (error) {
    console.error('[ai-credits] gift first use write failed', error);
  }
}

async function runOnGift<T>(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  gift: AiGiftBalance,
  now: Date,
  run: () => Promise<T>
): Promise<T> {
  reserveInflightGiftCredits(gift.giftId, AI_GIFT_RESERVED_CREDITS_PER_CALL);
  let charged = false;
  const onCharged = () => {
    if (charged) return;
    charged = true;
    void startGiftClock(deps, subject, gift, deps.now?.() ?? now);
  };
  try {
    return await runOnGiftCredits(gift.giftId, run, onCharged);
  } finally {
    releaseInflightGiftCredits(gift.giftId, AI_GIFT_RESERVED_CREDITS_PER_CALL);
  }
}

// Who the watch alert is about, with that subject's own readers: a user's
// spend includes the passes they claimed, a pass's is the pass's alone.
interface AlertTarget {
  claimKey: string;
  label: string;
  recordedCostSince: (since: Date) => Promise<number>;
  alertsSentSince: (since: Date) => Promise<number>;
  recordAlertSent: () => void;
}

function alertTargetFor(
  deps: AiBudgetDeps,
  subject: NormalizedSubject
): AlertTarget | null {
  if (subject.kind === 'user') {
    const userId = subject.userId;
    return {
      claimKey: `user:${userId}`,
      label: `User ${userId}`,
      recordedCostSince: (since) =>
        deps.reader.userRecordedCostSince(userId, since),
      alertsSentSince: (since) =>
        deps.reader.eventCountSince(ALERT_EVENT, userId, since),
      recordAlertSent: () =>
        track(ALERT_EVENT, { userId, props: withServerMarker({}) }),
    };
  }
  const passReader = deps.passReader;
  if (subject.kind === 'pass' && passReader != null) {
    const anonymousPassId = subject.anonymousPassId;
    return {
      claimKey: `pass:${anonymousPassId}`,
      label: `Anonymous pass ${anonymousPassId}`,
      recordedCostSince: (since) =>
        passReader.anonymousPassRecordedCostSince(anonymousPassId, since),
      alertsSentSince: (since) =>
        passReader.anonymousPassEventCountSince(
          ALERT_EVENT,
          anonymousPassId,
          since
        ),
      recordAlertSent: () =>
        track(ALERT_EVENT, { anonymousPassId, props: withServerMarker({}) }),
    };
  }
  return null;
}

async function maybeNotifyAlert(
  deps: AiBudgetDeps,
  target: AlertTarget,
  now: Date
): Promise<void> {
  const cost30d = await target.recordedCostSince(
    new Date(now.getTime() - ALERT_WINDOW_MS)
  );
  if (cost30d < AI_SPEND_ALERT_THRESHOLD_USD) {
    return;
  }
  const alreadySent = await target.alertsSentSince(
    new Date(now.getTime() - ALERT_DEDUP_MS)
  );
  if (alreadySent > 0) {
    return;
  }
  alertClaims.set(target.claimKey, { state: 'sent', at: now.getTime() });
  target.recordAlertSent();
  await deps.sendAlert(
    `[2anki] AI spend alert — ${target.label.toLowerCase()} crossed $${AI_SPEND_ALERT_THRESHOLD_USD} in 30 days`,
    `${target.label} is at $${cost30d.toFixed(2)} of AI spend over the ` +
      `trailing 30 days (alert threshold $${AI_SPEND_ALERT_THRESHOLD_USD}). ` +
      `No enforcement has happened — this is the watch signal. Spend ` +
      `breakdown: /ops AI usage.`
  );
}

// The watch alert is an ops signal for runaway spend, not part of the paying
// call's critical path, so it runs detached. A pass's allowance caps what it
// is charged, but calls Claude declined are not charged, so a pass that keeps
// retrying a declined file is watched the same way a user is.
function maybeNotifyAlertForSubject(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  now: Date
): void {
  const target = alertTargetFor(deps, subject);
  if (target == null) {
    return;
  }
  const { claimKey } = target;
  if (alertClaimHeld(claimKey, now)) {
    return;
  }
  const pending = { state: 'pending' as const, at: now.getTime() };
  alertClaims.set(claimKey, pending);
  const releaseIfPending = () => {
    if (alertClaims.get(claimKey) === pending) {
      alertClaims.delete(claimKey);
    }
  };
  void maybeNotifyAlert(deps, target, now)
    .then(releaseIfPending)
    .catch((error) => {
      releaseIfPending();
      console.error('[ai-credits] spend alert check failed', error);
    });
}

function reservedForSubject(subject: NormalizedSubject): number {
  if (subject.kind === 'user') {
    return reservedCreditsFor(subject.userId);
  }
  if (subject.kind === 'pass') {
    return reservedCreditsForPass(subject.anonymousPassId);
  }
  return 0;
}

function reserveForSubject(subject: NormalizedSubject, credits: number): void {
  if (subject.kind === 'user') {
    reserveInflightCredits(subject.userId, credits);
    return;
  }
  if (subject.kind === 'pass') {
    reserveInflightCreditsForPass(subject.anonymousPassId, credits);
  }
}

function releaseForSubject(subject: NormalizedSubject, credits: number): void {
  if (subject.kind === 'user') {
    releaseInflightCredits(subject.userId, credits);
  } else if (subject.kind === 'pass') {
    releaseInflightCreditsForPass(subject.anonymousPassId, credits);
  }
  notePlanHoldReleased(subject);
}

// The caller has no capacity for another metered call when the recorded
// balance, less the credits already reserved by in-flight calls, is spent.
// Subtracting reservations is what stops N concurrent chunks or pages from all
// passing on the same pre-call balance and overshooting the allowance N-fold.
function isBudgetSpent(
  status: AiBudgetStatus,
  subject: NormalizedSubject
): boolean {
  if (status.balance == null) {
    return status.exhausted;
  }
  return status.balance.credits - reservedForSubject(subject) <= 0;
}

// An account with no plan whose upload is paid with credits: the gift alone,
// bought credits alone, or the gift first and bought credits after it.
function paidWithCreditsAlone(subject: NormalizedSubject): boolean {
  return (
    subject.kind === 'user' &&
    (subject.aiGift === 'only' || subject.boughtCredits)
  );
}

type CreditPaidReading =
  | { kind: 'gift'; gift: AiGiftBalance }
  | { kind: 'bought'; balance: AiCreditBalance }
  | { kind: 'refuse' }
  | { kind: 'unreadable' };

// What the recorded balances say, before any hold is counted: the gift while
// it has recorded credits, bought credits once the gift's recorded balance is
// spent (never while gift credits are only held), and a refusal when neither
// covers a call. Holds are compared afterwards, synchronously, by the caller.
async function readCreditPaidBalances(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  now: Date
): Promise<CreditPaidReading> {
  if (subject.aiGift === 'only') {
    let gift: AiGiftBalance | null;
    try {
      gift = (await deps.computeGiftBalance?.(subject.userId, now)) ?? null;
    } catch (error) {
      console.error('[ai-credits] gift balance read failed', error);
      return { kind: 'unreadable' };
    }
    if (gift != null && gift.credits > 0) {
      return { kind: 'gift', gift };
    }
    if (!spillsToBoughtCredits(subject, gift)) {
      return { kind: 'refuse' };
    }
  }
  let balance: AiCreditBalance | null;
  try {
    balance = await balanceForSubject(deps, subject, now);
  } catch (error) {
    console.error('[ai-credits] bought credits read failed', error);
    return { kind: 'unreadable' };
  }
  if (balance == null || !boughtCreditsCover(balance)) {
    if (balance != null && balance.credits <= 0) {
      fireExhaustedOnce(deps, subject, balance.windowStart);
    }
    return { kind: 'refuse' };
  }
  return { kind: 'bought', balance };
}

// A running credit-paid call: counted in the line while it runs, and its
// outcome noted before its hold is released, so the waiter that release wakes
// already sees it.
async function runCountedInLine<T>(
  userId: number,
  run: () => Promise<T>
): Promise<T> {
  const line = creditLines.get(userId);
  if (line != null) {
    line.running += 1;
    line.attemptsSinceSuccess += 1;
  }
  try {
    const result = await run();
    if (line != null) line.attemptsSinceSuccess = 0;
    return result;
  } finally {
    if (line != null) line.running -= 1;
  }
}

async function runHoldingBoughtCredits<T>(
  subject: NormalizedSubject,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await runCountedInLine(subject.userId, () =>
      runOnBoughtCredits(run)
    );
  } finally {
    releaseForSubject(subject, BOUGHT_CREDITS_RESERVED_PER_CALL);
    noteHoldReleased(subject.userId);
  }
}

function currentTime(deps: AiBudgetDeps): Date {
  return deps.now?.() ?? new Date();
}

async function runHoldingGift<T>(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  gift: AiGiftBalance,
  now: Date,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await runCountedInLine(subject.userId, () =>
      runOnGift(deps, subject, gift, now, run)
    );
  } finally {
    noteHoldReleased(subject.userId);
  }
}

// A call that waited in line for a hold may be admitted long after its job was
// cancelled, so it reads the job again once it holds; refusing here releases
// the hold, which turns the next waiter away the same way.
async function runUnlessCancelled<T>(run: () => Promise<T>): Promise<T> {
  if (await conversionWasCancelled()) {
    throw new ConversionCancelledError();
  }
  return run();
}

// A call paid with credits runs once the recorded balance covers it beside
// the holds of calls already running; while it covers a hold but the holds
// are all taken, it waits in line and reads again when its turn comes (after
// the finished call's usage is written), so a long document converts as far
// as the credits truly go. Calls in flight never exceed the holds the balance
// covers, so the overshoot bound is the same as refusing would give. It is
// refused when the recorded balance no longer covers a hold. A read that fails
// refuses only its own call; the next waiter reads again, and only a second
// failure in a row stops the rest.
async function runOnCreditsWhenHeld<T>(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  arrivedAt: Date,
  run: () => Promise<T>
): Promise<T> {
  maybeNotifyAlertForSubject(deps, subject, arrivedAt);
  const line = joinCreditLine(subject.userId);
  try {
    return await takeTurnAndRun(deps, subject, line, () =>
      runUnlessCancelled(run)
    );
  } finally {
    leaveCreditLine(subject.userId, line);
  }
}

// The line's single reader: reads until no hold was released during the
// read, so the reading includes every finished call's cost. It leaves
// `line.reading` set; the caller checks again after resuming, then decides and
// clears it in the same synchronous step.
async function readOnce(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  line: CreditLine
): Promise<{ reading: CreditPaidReading; releasesBefore: number }> {
  line.reading = true;
  for (;;) {
    const releasesBefore = line.releases;
    let reading: CreditPaidReading;
    try {
      await settleRecordedSpend(deps);
      reading = await readCreditPaidBalances(deps, subject, currentTime(deps));
    } catch (error) {
      console.error('[ai-credits] credit-paid balance read failed', error);
      reading = { kind: 'unreadable' };
    }
    if (line.releases === releasesBefore) return { reading, releasesBefore };
  }
}

async function takeTurnAndRun<T>(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  line: CreditLine,
  run: () => Promise<T>
): Promise<T> {
  const userId = subject.userId;
  const kind = holdWaiterKind(subject);
  let position: 'front' | 'back' | null =
    line.reading || line.waiters.length > 0 ? 'back' : null;
  for (;;) {
    if (line.stopped) throw new AiCreditsExhaustedError();
    if (position != null) {
      const verdict = await waitInLineForHold(line, kind, position);
      if (verdict === 'timeout') {
        noteCreditPaidStop(userId, 'took_too_long');
        throw new AiCreditsExhaustedError();
      }
      if (verdict === 'refused') throw new AiCreditsExhaustedError();
    }
    let read = await readOnce(deps, subject, line);
    // Checked here, after the await, so a release that landed while this
    // call resumed is read again too. From here to the next await the
    // decision is synchronous, so a later release wakes the line.
    while (line.releases !== read.releasesBefore) {
      read = await readOnce(deps, subject, line);
    }
    const reading = read.reading;
    // One failed read is read again in place, so this call keeps its turn and
    // a partial deck stays the start of the document; a second failure in a
    // row stops this call and the line behind it.
    if (reading.kind === 'unreadable') {
      line.failedReads += 1;
      if (line.failedReads < 2) {
        position = null;
        continue;
      }
      line.reading = false;
      line.failedReads = 0;
      stopCreditLine(line, userId);
      throw new AiCreditsExhaustedError();
    }
    line.failedReads = 0;
    if (line.stopped) {
      line.reading = false;
      throw new AiCreditsExhaustedError();
    }
    // Calls kept failing (an outage, a revoked key): admit no more once the
    // plan's one-wave count has run without a success. While some of them
    // still run, wait for their outcome; a success resets the count.
    if (line.attemptsSinceSuccess >= CREDIT_LINE_MAX_ATTEMPTS_WITHOUT_SUCCESS) {
      if (line.running === 0) {
        line.reading = false;
        stopCreditLine(line, userId);
        throw new AiCreditsExhaustedError();
      }
      line.reading = false;
      position = 'front';
      continue;
    }
    if (reading.kind === 'refuse') {
      line.reading = false;
      refuseHoldWaiters(line, kind);
      throw new AiCreditsExhaustedError();
    }
    if (
      reading.kind === 'gift' &&
      reading.gift.credits - reservedGiftCreditsFor(reading.gift.giftId) > 0
    ) {
      const running = runHoldingGift(
        deps,
        subject,
        reading.gift,
        currentTime(deps),
        run
      );
      line.reading = false;
      wakeNextHoldWaiter(line);
      return running;
    }
    if (
      reading.kind === 'bought' &&
      boughtCreditsCover(reading.balance, reservedForSubject(subject))
    ) {
      reserveForSubject(subject, BOUGHT_CREDITS_RESERVED_PER_CALL);
      const running = runHoldingBoughtCredits(subject, run);
      line.reading = false;
      wakeNextHoldWaiter(line);
      return running;
    }
    // Every hold is taken by a running call, whose release wakes this one;
    // the next loop joins the front of the line before anything else runs.
    line.reading = false;
    position = 'front';
  }
}

// Pre-call guard for every metered Claude surface. Throws
// AiCreditsExhaustedError once the caller's allowance is spent; the interactive
// surfaces render that as a calm stop, and the upload path catches it to ship
// what was produced so a conversion never hard-fails at zero. A caller with
// neither a user id nor an anonymous pass id is skipped — the isPaying AI gate
// already excludes the truly anonymous. A signed-in user fails open on a read
// error; an anonymous pass holder (isPaying but signed out) is metered against
// their pass row and fails closed, so an unresolvable balance never yields
// unmetered AI.
export async function assertAiBudget(
  subject: AiSpendSubject,
  deps?: AiBudgetDeps
): Promise<void> {
  const normalized = normalizeSubject(subject);
  if (normalized.kind === 'none') {
    return;
  }
  let resolved: AiBudgetDeps;
  try {
    resolved = deps ?? defaultDeps();
  } catch (error) {
    // An anonymous pass fails closed: no readers means no way to prove the
    // pass has headroom, so it gets no AI rather than unmetered AI.
    console.error('[ai-credits] guard init failed', error);
    if (failsClosed(normalized)) {
      throw new AiCreditsExhaustedError();
    }
    return;
  }
  const now = resolved.now?.() ?? new Date();
  if (paidWithCreditsAlone(normalized)) {
    maybeNotifyAlertForSubject(resolved, normalized, now);
    const reading = await readCreditPaidBalances(resolved, normalized, now);
    if (reading.kind === 'refuse') {
      throw new AiCreditsExhaustedError();
    }
    return;
  }
  const status = await budgetStatusFor(normalized, resolved);
  maybeNotifyAlertForSubject(resolved, normalized, now);
  if (isBudgetSpent(status, normalized)) {
    if (
      normalized.aiGift === 'fallback' &&
      status.exhausted &&
      giftHasHeadroom(await giftBalanceFor(resolved, normalized, now))
    ) {
      return;
    }
    throw new AiCreditsExhaustedError();
  }
}

// The concurrency-safe form of the guard for the metered call sites that fan
// out (every chunk, every PDF page). It admits the call only if the balance,
// less in-flight reservations, is still positive, then reserves a conservative
// slice for the duration of the call and releases it when the call settles. The
// check-and-reserve runs synchronously after the balance read, so two
// concurrent admissions coordinate through the reservation ledger even when
// they read the same pre-call balance. Reservations live in one process; a
// second conversion for the same subject in another worker thread does not
// share them, so overshoot is bounded per process, not eliminated cluster-wide.
export async function withAiBudget<T>(
  subject: AiSpendSubject,
  run: () => Promise<T>,
  deps?: AiBudgetDeps
): Promise<T> {
  if (await conversionWasCancelled()) {
    throw new ConversionCancelledError();
  }
  const normalized = normalizeSubject(subject);
  if (normalized.kind === 'none') {
    return run();
  }
  let resolved: AiBudgetDeps;
  try {
    resolved = deps ?? defaultDeps();
  } catch (error) {
    // An anonymous pass fails closed (see assertAiBudget); a user fails open.
    console.error('[ai-credits] guard init failed', error);
    if (failsClosed(normalized)) {
      throw new AiCreditsExhaustedError();
    }
    return run();
  }
  const now = resolved.now?.() ?? new Date();
  if (paidWithCreditsAlone(normalized)) {
    return runOnCreditsWhenHeld(resolved, normalized, now, run);
  }
  return runOnPlanWhenHeld(resolved, normalized, now, run);
}

// A plan or pass call runs while the recorded balance, less the holds of
// calls already running, covers it. While the recorded balance has credits
// but every hold is taken, it waits for a running call to finish and reads
// again, so a document cut into many chunks converts as far as the credits
// truly go instead of stopping with credits left. Calls in flight never
// exceed the holds the balance covers, so the overshoot bound is the one
// refusing gave. It is refused once the recorded balance is spent, after
// CREDIT_HOLD_WAIT_MAX_MS with no hold released, or once the one-wave count of
// calls has run without a success, in the line or in its document. A document
// part checks the count when it arrives too, since a document sends every part
// fresh; any other call checks it only after waiting, so a chat reply is never
// refused for a line it found free.
async function runOnPlanWhenHeld<T>(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  arrivedAt: Date,
  run: () => Promise<T>
): Promise<T> {
  const key = planHoldKey(subject);
  const line = joinPlanHoldLine(key);
  const waitEndsAt = planWaitEndFor(Date.now());
  const document = documentParts.getStore();
  let waited = false;
  let passedOn = false;
  try {
    let read = await readPlanStatus(deps, subject, line);
    maybeNotifyAlertForSubject(deps, subject, arrivedAt);
    for (;;) {
      // Checked here, after the await, so a release that landed while this
      // call resumed is read again too. From here to the hold the decision is
      // synchronous, so a later release wakes the line.
      if (line.releases !== read.releasesBefore) {
        read = await readPlanStatus(deps, subject, line);
        continue;
      }
      const status = read.status;
      const holdingForOutcomes =
        (waited || document != null) && planCallsInOutage(line, document);
      if (!holdingForOutcomes && !isBudgetSpent(status, subject)) {
        passedOn = true;
        return await runHoldingPlanCredits(
          subject,
          line,
          document,
          waited ? () => runUnlessCancelled(run) : run
        );
      }
      // The gift is drawn only once the plan's recorded balance is spent, not
      // while plan credits are merely reserved by calls still running.
      if (
        !holdingForOutcomes &&
        subject.aiGift === 'fallback' &&
        status.exhausted
      ) {
        const gift = await giftBalanceFor(deps, subject, currentTime(deps));
        if (giftHasHeadroom(gift)) {
          if (waited) wakeNextPlanWaiter(line);
          passedOn = true;
          return await runOnGift(
            deps,
            subject,
            gift,
            waited ? currentTime(deps) : arrivedAt,
            waited ? () => runUnlessCancelled(run) : run
          );
        }
      }
      if (!mayWaitForPlanHold(status, subject, line, document)) break;
      const verdict = await waitForPlanHold(
        line,
        waited ? 'front' : 'back',
        waitEndsAt
      );
      if (verdict === 'timeout') break;
      waited = true;
      read = await readPlanStatus(deps, subject, line);
    }
    // budgetStatusFor already fires the event when the raw balance is spent;
    // the stop with a positive balance is the case it never sees, so record it
    // here.
    const lastBalance = read.status.balance;
    if (lastBalance != null && lastBalance.credits > 0) {
      fireExhaustedOnce(deps, subject, lastBalance.windowStart);
    }
    throw new AiCreditsExhaustedError();
  } finally {
    // A woken call that leaves without a hold passes its turn on, so the next
    // waiter reads for itself instead of waiting for a release that already
    // came.
    if (waited && !passedOn) wakeNextPlanWaiter(line);
    leavePlanHoldLine(key, line);
  }
}

// Reads until no hold of the line was released during the read, so a call
// that finished meanwhile is in the balance as well as gone from the holds.
async function readPlanStatus(
  deps: AiBudgetDeps,
  subject: NormalizedSubject,
  line: PlanHoldLine
): Promise<{ status: AiBudgetStatus; releasesBefore: number }> {
  for (;;) {
    const releasesBefore = line.releases;
    await settleRecordedSpend(deps);
    const status = await budgetStatusFor(subject, deps);
    if (line.releases === releasesBefore) return { status, releasesBefore };
  }
}

async function runHoldingPlanCredits<T>(
  subject: NormalizedSubject,
  line: PlanHoldLine,
  document: DocumentAttempts | undefined,
  run: () => Promise<T>
): Promise<T> {
  reserveForSubject(subject, RESERVED_CREDITS_PER_INFLIGHT_CALL);
  line.running += 1;
  line.attemptsSinceSuccess += 1;
  if (document != null) document.attemptsSinceSuccess += 1;
  try {
    const result = await run();
    line.attemptsSinceSuccess = 0;
    if (document != null) document.attemptsSinceSuccess = 0;
    return result;
  } finally {
    line.running -= 1;
    releaseForSubject(subject, RESERVED_CREDITS_PER_INFLIGHT_CALL);
    // The account's credit-paid waiters share the user ledger with this call,
    // so its release lets the next of them read again.
    if (subject.kind === 'user') noteHoldReleased(subject.userId);
  }
}
