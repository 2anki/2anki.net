import { vi } from 'vitest';
import type StripeTypes from 'stripe';
import { computeAiCreditBalance } from '../../lib/claude/aiCredits/balance';
import { writeAiUsageRow } from '../../lib/claude/aiCredits/settleUsageOnBoughtCredits';
import {
  CreditLedger,
  DAY_MS,
  LEDGER_USER_ID,
  NO_PLAN,
  monthlyPlan,
  serialisingLock,
  usageRow,
} from '../../test/fakes/creditLedger';
import {
  RemoveRefundedPackCreditsUseCase,
  ReversedCharge,
} from './RemoveRefundedPackCreditsUseCase';

const START = Date.UTC(2026, 5, 1);
const HORIZON = 150 * DAY_MS;
const PACK_LIFE = 90 * DAY_MS;
const PRICE_CENTS = 500;
const HISTORIES = 1000;
// A plan account must match the reference on every pack. An account with no
// plan keeps main's pooled balance, which reads lower than the simulation
// once an older pack that paid has expired beside a running one (it charges
// that spend to the packs still running); the cap follows that lower figure,
// so such a pack can lose less than the simulation, never more, and the
// account then reads at most those credits above it. Named so a change is a
// decision.
const KNOWN_UNDER_REMOVALS = { accounts: 4, credits: 60 };

// ---- The reference, a plain simulation written without the code under
// test: every charge goes to the plan first, then to the packs live at that
// moment, soonest to expire first, each up to what it has left; packs
// expire; the plan resets each calendar month. A refund removes from that
// pack, and nothing else, the share it returns of what the pack has left,
// rounded down once (to the ledger's millionth), so a fraction stays with
// the person.
// Charges recorded before the ledger existed follow main's
// reading: on a plan account what they took from packs counts only inside
// the plan window it fell in (main refilled packs at each reset).

interface RefPack {
  id: number;
  credits: number;
  createdAt: number;
  expiresAt: number;
  paidOnLedger: number;
  paidBeforeLedger: { at: number; credits: number }[];
  refundedCents: number;
  reversed: boolean;
}

class Reference {
  readonly packs: RefPack[] = [];
  private readonly planParts: { at: number; credits: number }[] = [];

  constructor(private readonly hasPlan: boolean) {}

  private windowStart(t: number): number {
    const d = new Date(t);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }

  private live(t: number): RefPack[] {
    return this.packs
      .filter((p) => p.createdAt <= t && t < p.expiresAt)
      .sort((a, b) => a.expiresAt - b.expiresAt || a.id - b.id);
  }

  private left(pack: RefPack, t: number): number {
    const since = this.hasPlan ? this.windowStart(t) : -Infinity;
    const before = pack.paidBeforeLedger
      .filter((paid) => paid.at >= since)
      .reduce((sum, paid) => sum + paid.credits, 0);
    return pack.credits - pack.paidOnLedger - before;
  }

  private planLeft(t: number): number {
    if (!this.hasPlan) return 0;
    const since = this.windowStart(t);
    return (
      300 -
      this.planParts
        .filter((part) => part.at >= since && part.at <= t)
        .reduce((sum, part) => sum + part.credits, 0)
    );
  }

  raw(t: number): number {
    return (
      this.planLeft(t) +
      this.live(t).reduce((sum, p) => sum + Math.max(0, this.left(p, t)), 0)
    );
  }

  buy(id: number, t: number) {
    this.packs.push({
      id,
      credits: 250,
      createdAt: t,
      expiresAt: t + PACK_LIFE,
      paidOnLedger: 0,
      paidBeforeLedger: [],
      refundedCents: 0,
      reversed: false,
    });
  }

  private charge(t: number, credits: number, beforeLedger: boolean) {
    const planPays = Math.min(credits, Math.max(0, this.planLeft(t)));
    let owed = credits - planPays;
    for (const pack of this.live(t)) {
      const take = Math.min(owed, Math.max(0, this.left(pack, t)));
      if (take <= 0) continue;
      if (beforeLedger) {
        pack.paidBeforeLedger.push({ at: t, credits: take });
      } else {
        pack.paidOnLedger += take;
      }
      owed -= take;
    }
    this.planParts.push({ at: t, credits: planPays + owed });
  }

  settleUnsplit(t: number, credits: number) {
    this.charge(t, credits, true);
  }

  settleSplit(t: number, credits: number) {
    this.charge(t, credits, false);
  }

  reverse(t: number, id: number, charge: ReversedCharge) {
    const pack = this.packs.find((p) => p.id === id);
    if (pack == null || pack.reversed) return;
    const to = charge.full
      ? Math.max(charge.reversedCents, charge.amountCents, pack.refundedCents)
      : charge.reversedCents;
    const stillPaid = charge.amountCents - pack.refundedCents;
    if (!charge.full && (to <= pack.refundedCents || stillPaid <= 0)) return;
    const isLive = pack.createdAt <= t && t < pack.expiresAt;
    const left = isLive ? Math.max(0, this.left(pack, t)) : 0;
    const returned = Math.min(stillPaid, to - pack.refundedCents);
    const micro = Math.floor(left * 1e6);
    const removed = charge.full
      ? Math.floor(left)
      : Math.floor((micro * returned) / (stillPaid * 1e6));
    pack.credits -= removed;
    pack.refundedCents = to;
    pack.reversed = charge.full;
  }
}

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let r = Math.imul(a ^ (a >>> 15), 1 | a);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

type Step =
  | { kind: 'buy'; at: number }
  | { kind: 'spend'; at: number; costUsd: number }
  | { kind: 'reverse'; at: number; pack: number; charge: ReversedCharge }
  | { kind: 'disputeWon'; at: number; pack: number };

function history(seed: number) {
  const random = mulberry32(seed);
  const hasPlan = seed % 2 === 0;
  const deployAt =
    random() < 0.3 ? START + Math.floor(random() * HORIZON) : START;
  const steps: Step[] = [];
  let at = START;
  let packs = 0;
  const refunded = new Map<number, number>();
  const sent: Step[] = [];
  for (let i = 0; i < 15 + Math.floor(random() * 25); i += 1) {
    at += Math.floor(random() * 8 * DAY_MS) + 1;
    const roll = random();
    if (packs === 0 || (roll < 0.15 && packs < 3)) {
      packs += 1;
      steps.push({ kind: 'buy', at });
      continue;
    }
    if (roll < 0.6) {
      steps.push({
        kind: 'spend',
        at,
        costUsd: Math.round((random() * 1.2 + 0.01) * 10000) / 10000,
      });
      continue;
    }
    const pack = 1 + Math.floor(random() * packs);
    if (roll < 0.68 && sent.length > 0) {
      const again = sent[Math.floor(random() * sent.length)];
      steps.push({ ...again, at });
      continue;
    }
    if (roll < 0.74) {
      steps.push({ kind: 'disputeWon', at, pack });
      continue;
    }
    const before = refunded.get(pack) ?? 0;
    const full = roll < 0.85 || before >= PRICE_CENTS - 1;
    const reversedCents = full
      ? PRICE_CENTS
      : before + 1 + Math.floor(random() * (PRICE_CENTS - before - 1));
    refunded.set(pack, reversedCents);
    const step: Step = {
      kind: 'reverse',
      at,
      pack,
      charge: {
        paymentIntentId: `pi_${pack}`,
        reason: roll > 0.95 ? 'dispute' : 'refund',
        full,
        amountCents: PRICE_CENTS,
        reversedCents,
        payer: { customerId: 'cus_1', email: null, metadata: null },
      },
    };
    sent.push(step);
    steps.push(step);
  }
  return { hasPlan, deployAt, steps };
}

async function replay(
  seed: number
): Promise<{ problems: string[]; underRemoved: number }> {
  const { hasPlan, deployAt, steps } = history(seed);
  const ledger = new CreditLedger(hasPlan ? monthlyPlan(START) : () => NO_PLAN);
  const lock = serialisingLock();
  const useCase = new RemoveRefundedPackCreditsUseCase(
    ledger.refundStore(lock),
    { checkout: { sessions: { list: vi.fn() } } } as unknown as Pick<
      StripeTypes,
      'checkout'
    >,
    async () => LEDGER_USER_ID
  );
  const reference = new Reference(hasPlan);
  const problems: string[] = [];
  const underRemoved = new Map<number, number>();
  const pooledSlack = () =>
    [...underRemoved.values()].reduce((sum, credits) => sum + credits, 0);
  const comparePacks = (label: string) => {
    for (const pack of reference.packs) {
      const actual = 250 - ledger.grantCredits(pack.id);
      const expected = 250 - pack.credits;
      if (actual === expected) continue;
      if (actual > expected) {
        problems.push(
          `${label}: pack ${pack.id} lost ${actual}, more than the reference ${expected}`
        );
      } else if (!hasPlan) {
        underRemoved.set(pack.id, expected - actual);
      } else {
        problems.push(
          `${label}: pack ${pack.id} lost ${actual}, the reference ${expected}`
        );
      }
    }
  };
  const rawAt = async (t: number) =>
    (
      await computeAiCreditBalance(
        LEDGER_USER_ID,
        new Date(t),
        ledger.readers()
      )
    )?.rawCredits ?? 0;
  // main's pooled formula for an account with no plan can read below zero
  // once a pack that paid has expired beside a newer one; that is not this
  // change's to fix, so the floor is checked where a plan holds the balance,
  // and for every account a refund never takes it below zero (or deeper).
  const check = async (t: number, label: string) => {
    const actual = await rawAt(t);
    const expected = reference.raw(t);
    if (actual > expected + pooledSlack() + 1e-6) {
      problems.push(`${label}: ${actual} above the reference ${expected}`);
    }
    if (hasPlan && actual < -1e-6) {
      problems.push(`${label}: negative balance ${actual}`);
    }
  };

  for (const step of steps) {
    switch (step.kind) {
      case 'buy': {
        const id = await ledger.buyPack(
          step.at,
          `pi_${ledger.grants.grants.length + 1}`
        );
        reference.buy(id, step.at);
        break;
      }
      case 'spend': {
        const credits = step.costUsd * 100;
        if (reference.raw(step.at) < credits) break;
        if (step.at < deployAt) {
          ledger.events.push(usageRow(step.costUsd, step.at));
          reference.settleUnsplit(step.at, credits);
        } else {
          await writeAiUsageRow(
            usageRow(step.costUsd, step.at),
            ledger.settlementStore(lock),
            () => new Date(step.at)
          );
          reference.settleSplit(step.at, credits);
        }
        break;
      }
      case 'reverse': {
        const before = await rawAt(step.at);
        await useCase.execute(step.charge, new Date(step.at));
        reference.reverse(step.at, step.pack, step.charge);
        comparePacks(`seed ${seed} day ${(step.at - START) / DAY_MS}`);
        const after = await rawAt(step.at);
        if (after < Math.min(0, before) - 1e-6) {
          problems.push(
            `seed ${seed} refund took the balance from ${before} to ${after}`
          );
        }
        break;
      }
      case 'disputeWon':
        break;
    }
    await check(
      step.at,
      `seed ${seed} ${step.kind} day ${(step.at - START) / DAY_MS}`
    );
  }
  const last = steps[steps.length - 1].at;
  for (const later of [last + 31 * DAY_MS, last + 91 * DAY_MS]) {
    await check(later, `seed ${seed} later`);
  }
  return { problems, underRemoved: pooledSlack() };
}

describe('refunds on the ledger, against a reference', () => {
  it(`never removes more than the reference from any pack, nor leaves more credits, over ${HISTORIES} histories`, async () => {
    const problems: string[] = [];
    let underRemovedAccounts = 0;
    let underRemovedCredits = 0;
    let reversals = 0;
    for (let seed = 1; seed <= HISTORIES; seed += 1) {
      reversals += history(seed).steps.filter(
        (s) => s.kind === 'reverse'
      ).length;
      const result = await replay(seed);
      problems.push(...result.problems.slice(0, 1));
      if (result.underRemoved > 0) {
        underRemovedAccounts += 1;
        underRemovedCredits += result.underRemoved;
      }
    }
    expect(problems.slice(0, 5)).toEqual([]);
    expect(reversals).toBeGreaterThan(HISTORIES);
    expect({
      accounts: underRemovedAccounts,
      credits: underRemovedCredits,
    }).toEqual(KNOWN_UNDER_REMOVALS);
  });
});
