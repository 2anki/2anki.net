import { vi } from 'vitest';
import type { EventRow } from '../../../data_layer/EventsRepository';
import {
  AiCreditsExhaustedError,
  assertAiBudget,
  resetAiSpendClaims,
} from '../aiSpendGuard';
import { PlanInputs } from './allowance';
import {
  AiCreditBalanceReaders,
  GrantCreditsLeft,
  computeAiCreditBalance,
  purchasedCreditsOnly,
} from './balance';
import {
  computeAiCreditBalance as mainComputeAiCreditBalance,
  purchasedCreditsOnly as mainPurchasedCreditsOnly,
} from '../../../test/fixtures/mainAiCreditBalance';
import {
  UsageSettlementStore,
  writeAiUsageRow,
} from './settleUsageOnBoughtCredits';

vi.mock('../../../services/events/track', () => ({ track: vi.fn() }));

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 0, 1);
const HORIZON = 240 * DAY;
const PACK_CREDITS = 250;
const PACK_LIFE = 90 * DAY;
const USER_ID = 7;

interface Grant {
  id: number;
  amount: number;
  createdAt: number;
  expiresAt: number;
}

interface Ledger {
  grants: Grant[];
  events: EventRow[];
  planAt: (at: number) => PlanInputs;
}

const at = (row: EventRow) => (row.created_at as Date).getTime();
const charged = (row: EventRow) =>
  row.props.billable !== false && row.props.gift_id == null;

function grantsLeft(ledger: Ledger, now: number): GrantCreditsLeft[] {
  return ledger.grants
    .filter((grant) => grant.createdAt <= now && now < grant.expiresAt)
    .sort((a, b) => a.expiresAt - b.expiresAt || a.id - b.id)
    .map((grant) => {
      const spent = ledger.events.reduce((sum, row) => {
        const byGrant = row.props.bought_credit_grants as
          | Record<string, number>
          | undefined;
        return sum + (byGrant?.[String(grant.id)] ?? 0);
      }, 0);
      return {
        id: grant.id,
        expiresAt: new Date(grant.expiresAt),
        creditsLeft: grant.amount - spent,
      };
    });
}

function ledgerReaders(ledger: Ledger): AiCreditBalanceReaders {
  const live = (now: Date) =>
    ledger.grants.filter(
      (g) => g.createdAt <= now.getTime() && now.getTime() < g.expiresAt
    );
  const sumLive = async (_userId: number, now: Date) =>
    live(now).reduce((sum, g) => sum + g.amount, 0);
  const costSince = (since: Date) =>
    ledger.events
      .filter((row) => at(row) >= since.getTime() && charged(row))
      .reduce((sum, row) => sum + Number(row.props.cost_usd), 0);
  return {
    getPlanInputs: async (_userId, now) => ledger.planAt(now.getTime()),
    sumActiveCredits: sumLive,
    sumActivePurchasedCredits: sumLive,
    activeGrantsLeft: async (_userId, now) => grantsLeft(ledger, now.getTime()),
    activePurchasedGrantsLeft: async (_userId, now) =>
      grantsLeft(ledger, now.getTime()),
    activeGrantWindow: async (_userId, now) => {
      const active = live(now);
      if (active.length === 0) return null;
      return {
        windowStart: new Date(Math.min(...active.map((g) => g.createdAt))),
        windowEnd: new Date(Math.max(...active.map((g) => g.expiresAt))),
      };
    },
    userCostSince: async (_userId, since) => costSince(since),
    userCostSplitSince: async (_userId, since) => ({
      costUsd: costSince(since),
      boughtCredits: ledger.events
        .filter((row) => at(row) >= since.getTime() && charged(row))
        .reduce((sum, row) => sum + Number(row.props.bought_credits ?? 0), 0),
    }),
  };
}

function serialisingLock() {
  const tails = new Map<number, Promise<void>>();
  return async (userId: number, run: () => Promise<void>) => {
    const previous = tails.get(userId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    tails.set(
      userId,
      previous.then(() => current)
    );
    await previous;
    try {
      await run();
    } finally {
      release();
    }
  };
}

function ledgerStore(
  ledger: Ledger,
  readers: AiCreditBalanceReaders,
  lock: (userId: number, run: () => Promise<void>) => Promise<void>
): UsageSettlementStore {
  const insert = async (row: EventRow) => {
    ledger.events.push(row);
  };
  return {
    activeGrantsLeft: readers.activeGrantsLeft,
    insert,
    withAccountLock: (userId, settle) =>
      lock(userId, () => settle({ readers, insert })),
  };
}

function usageRow(costUsd: number, when: number, billable = true): EventRow {
  return {
    name: 'ai_usage_recorded',
    user_id: USER_ID,
    props: {
      surface: 'conversion',
      cost_usd: costUsd,
      ...(billable ? {} : { billable: false }),
    },
    created_at: new Date(when),
  };
}

// ---- The reference: events in time order, plan first, then the packs that
// expire soonest, packs expire, plans reset. Written from the rules, not from
// the code under test.

function addMonthsRef(start: number, months: number): number {
  const date = new Date(start);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(
    year,
    month,
    Math.min(date.getUTCDate(), lastDay),
    date.getUTCHours(),
    date.getUTCMinutes()
  );
}

type PassKind = '24h' | '7d' | '120d';
const PASS = {
  '24h': { credits: 300, life: DAY },
  '7d': { credits: 500, life: 7 * DAY },
  '120d': { credits: 1500, life: 120 * DAY },
} as const;

type Segment =
  | {
      kind: 'subscription';
      start: number;
      end: number;
      anchor: number;
      periodMonths: 1 | 12;
      legacy: boolean;
    }
  | {
      kind: 'passes';
      start: number;
      end: number;
      passes: { kind: PassKind; expiresAt: number }[];
    }
  | { kind: 'lifetime' | 'comp'; start: number; end: number };

const NO_PLAN: PlanInputs = {
  passes: [],
  subscriptions: [],
  patreon: false,
  ankifyAccess: false,
};

function periodOf(segment: Segment & { kind: 'subscription' }, t: number) {
  let n = 0;
  while (addMonthsRef(segment.anchor, (n + 1) * segment.periodMonths) <= t) {
    n += 1;
  }
  return {
    start: addMonthsRef(segment.anchor, n * segment.periodMonths),
    end: addMonthsRef(segment.anchor, (n + 1) * segment.periodMonths),
  };
}

function segmentAt(segments: Segment[], t: number): Segment | null {
  return segments.find((s) => s.start <= t && t < s.end) ?? null;
}

function planInputsAt(segments: Segment[], t: number): PlanInputs {
  const segment = segmentAt(segments, t);
  if (segment == null) return NO_PLAN;
  switch (segment.kind) {
    case 'subscription': {
      const period = periodOf(segment, t);
      return {
        ...NO_PLAN,
        subscriptions: [
          {
            periodStart: new Date(period.start),
            periodEnd: new Date(period.end),
            unitAmount: segment.legacy ? 200 : 799,
          },
        ],
      };
    }
    case 'passes':
      return {
        ...NO_PLAN,
        passes: segment.passes
          .filter(
            (p) => p.expiresAt - PASS[p.kind].life <= t && t < p.expiresAt
          )
          .map((p) => ({ kind: p.kind, expiresAt: new Date(p.expiresAt) })),
      };
    case 'lifetime':
      return { ...NO_PLAN, patreon: true };
    case 'comp':
      return { ...NO_PLAN, ankifyAccess: true };
  }
}

function referencePlanAt(
  segments: Segment[],
  t: number
): { credits: number; windowStart: number } | null {
  const segment = segmentAt(segments, t);
  if (segment == null) return null;
  switch (segment.kind) {
    case 'subscription': {
      const period = periodOf(segment, t);
      let windowStart = period.start;
      for (let n = 1; addMonthsRef(period.start, n) <= t; n += 1) {
        windowStart = addMonthsRef(period.start, n);
      }
      return { credits: segment.legacy ? 100 : 300, windowStart };
    }
    case 'passes': {
      const active = segment.passes.filter(
        (p) => p.expiresAt - PASS[p.kind].life <= t && t < p.expiresAt
      );
      if (active.length === 0) return null;
      return {
        credits: active.reduce((sum, p) => sum + PASS[p.kind].credits, 0),
        windowStart: Math.min(
          ...active.map((p) => p.expiresAt - PASS[p.kind].life)
        ),
      };
    }
    case 'lifetime':
    case 'comp': {
      const d = new Date(t);
      return {
        credits: 300,
        windowStart: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1),
      };
    }
  }
}

interface ReferenceCharge {
  at: number;
  plan: number;
}

class Reference {
  readonly charges: ReferenceCharge[] = [];
  readonly paid = new Map<number, number>();

  constructor(
    private readonly segments: Segment[],
    private readonly grants: Grant[]
  ) {}

  private live(t: number): Grant[] {
    return this.grants
      .filter((g) => g.createdAt <= t && t < g.expiresAt)
      .sort((a, b) => a.expiresAt - b.expiresAt || a.id - b.id);
  }

  private planSpent(t: number, windowStart: number): number {
    return this.charges
      .filter((c) => c.at >= windowStart && c.at <= t)
      .reduce((sum, c) => sum + c.plan, 0);
  }

  chargeUnsplit(t: number, credits: number) {
    this.charges.push({ at: t, plan: credits });
  }

  chargeSplit(t: number, credits: number) {
    const plan = referencePlanAt(this.segments, t);
    const planLeft =
      plan == null ? 0 : plan.credits - this.planSpent(t, plan.windowStart);
    let owed = credits - Math.min(credits, Math.max(0, planLeft));
    for (const grant of this.live(t)) {
      const left = Math.max(0, grant.amount - (this.paid.get(grant.id) ?? 0));
      const take = Math.min(owed, left);
      this.paid.set(grant.id, (this.paid.get(grant.id) ?? 0) + take);
      owed -= take;
    }
    const fromPacks = credits - Math.min(credits, Math.max(0, planLeft)) - owed;
    this.charges.push({ at: t, plan: credits - fromPacks });
  }

  balanceAt(t: number): number | null {
    const plan = referencePlanAt(this.segments, t);
    const packs = this.live(t).reduce(
      (sum, g) => sum + Math.max(0, g.amount - (this.paid.get(g.id) ?? 0)),
      0
    );
    if (plan == null) return null;
    return plan.credits - this.planSpent(t, plan.windowStart) + packs;
  }
}

// main's balance, kept here to compare against: pooled allowance + unexpired
// grants − spend in the plan window; with no plan, unexpired grants − spend
// since the earliest of them was bought.
function mainBalance(
  segments: Segment[],
  grants: Grant[],
  costs: { at: number; credits: number }[],
  t: number
): number | null {
  const live = grants.filter((g) => g.createdAt <= t && t < g.expiresAt);
  const pool = live.reduce((sum, g) => sum + g.amount, 0);
  const plan = referencePlanAt(segments, t);
  const spentSince = (since: number) =>
    costs
      .filter((c) => c.at >= since && c.at <= t)
      .reduce((sum, c) => sum + c.credits, 0);
  if (plan != null) {
    return plan.credits + pool - spentSince(plan.windowStart);
  }
  if (pool <= 0) return null;
  return pool - spentSince(Math.min(...live.map((g) => g.createdAt)));
}

// ---- Seeded histories.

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

const ANCHORS = [
  Date.UTC(2026, 0, 1),
  Date.UTC(2026, 0, 15),
  Date.UTC(2026, 0, 29),
  Date.UTC(2026, 0, 30),
  Date.UTC(2026, 0, 31),
  Date.UTC(2026, 2, 31),
];

const SCENARIOS = [
  'monthly',
  'annual',
  'lapsed',
  'upgrade',
  'downgrade',
  'passes',
  'lifetime',
  'comp',
  'free',
  'subscribedAfterPack',
] as const;
type Scenario = (typeof SCENARIOS)[number];

interface History {
  scenario: Scenario;
  segments: Segment[];
  grants: Grant[];
  events: { at: number; costUsd: number; billable: boolean }[];
  deployAt: number;
}

function generate(seed: number): History {
  const random = mulberry32(seed);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length)];
  const scenario = SCENARIOS[seed % SCENARIOS.length];
  const end = T0 + HORIZON;
  const anchor = pick(ANCHORS);
  const sub = (
    start: number,
    stop: number,
    from: number,
    periodMonths: 1 | 12,
    legacy: boolean
  ): Segment => ({
    kind: 'subscription',
    start,
    end: stop,
    anchor: from,
    periodMonths,
    legacy,
  });
  let segments: Segment[] = [];
  switch (scenario) {
    case 'monthly':
      segments = [sub(anchor, end, anchor, 1, random() < 0.2)];
      break;
    case 'annual':
      segments = [sub(anchor, end, anchor, 12, false)];
      break;
    case 'lapsed': {
      const stop = addMonthsRef(anchor, 1 + Math.floor(random() * 2));
      const restart = stop + Math.floor(random() * 40 + 1) * DAY;
      segments = [
        sub(anchor, stop, anchor, 1, false),
        sub(restart, end, restart, 1, false),
      ];
      break;
    }
    case 'upgrade':
    case 'downgrade': {
      const change = addMonthsRef(anchor, 1 + Math.floor(random() * 3));
      const legacyFirst = scenario === 'upgrade';
      segments = [
        sub(anchor, change, anchor, 1, legacyFirst),
        sub(change, end, anchor, 1, !legacyFirst),
      ];
      break;
    }
    case 'passes': {
      const kinds: PassKind[] = ['24h', '7d', '120d'];
      const passes = [
        {
          kind: pick(kinds),
          expiresAt: T0 + Math.floor(random() * 20 + 2) * DAY,
        },
        {
          kind: pick(kinds),
          expiresAt: T0 + Math.floor(random() * 200 + 30) * DAY,
        },
      ];
      segments = [{ kind: 'passes', start: T0, end, passes }];
      break;
    }
    case 'lifetime':
    case 'comp':
      segments = [{ kind: scenario, start: T0, end }];
      break;
    case 'subscribedAfterPack': {
      const start = T0 + Math.floor(random() * 60 + 20) * DAY;
      segments = [sub(start, end, start, 1, false)];
      break;
    }
    case 'free':
      segments = [];
      break;
  }

  const packTimes = Array.from({ length: Math.floor(random() * 4) }, () =>
    scenario === 'subscribedAfterPack' && random() < 0.6
      ? T0 + Math.floor(random() * 20) * DAY
      : T0 + Math.floor(random() * HORIZON)
  ).sort((a, b) => a - b);
  const grants = packTimes.map((createdAt, index) => ({
    id: index + 1,
    amount: PACK_CREDITS,
    createdAt,
    expiresAt: createdAt + PACK_LIFE,
  }));

  const boundaries = [
    ...segments.map((s) => s.start),
    ...segments.flatMap((s) =>
      s.kind === 'subscription'
        ? [0, 1, 2, 3, 4].map((n) => addMonthsRef(s.anchor, n))
        : []
    ),
    ...grants.flatMap((g) => [g.createdAt, g.expiresAt]),
  ].filter((t) => t >= T0 && t < end);
  const events = Array.from({ length: 8 + Math.floor(random() * 33) }, () => ({
    at:
      boundaries.length > 0 && random() < 0.2
        ? pick(boundaries)
        : T0 + Math.floor(random() * HORIZON),
    costUsd: Math.round((random() * 1.5 + 0.01) * 10000) / 10000,
    billable: random() > 0.1,
  })).sort((a, b) => a.at - b.at);

  const deployRoll = random();
  let deployAt = T0 + Math.floor(random() * HORIZON);
  if (deployRoll < 0.2) deployAt = Number.POSITIVE_INFINITY;
  else if (deployRoll < 0.45) deployAt = Number.NEGATIVE_INFINITY;
  return { scenario, segments, grants, events, deployAt };
}

const HISTORIES = 600;

async function replay(history: History) {
  const ledger: Ledger = {
    grants: history.grants,
    events: [],
    planAt: (t) => planInputsAt(history.segments, t),
  };
  const readers = ledgerReaders(ledger);
  const store = ledgerStore(ledger, readers, serialisingLock());
  const reference = new Reference(history.segments, history.grants);
  const costs: { at: number; credits: number }[] = [];
  const mismatches: string[] = [];

  for (const event of history.events) {
    const credits = event.costUsd * 100;
    if (event.at < history.deployAt) {
      ledger.events.push(usageRow(event.costUsd, event.at, event.billable));
      if (event.billable) reference.chargeUnsplit(event.at, credits);
    } else {
      await writeAiUsageRow(
        usageRow(event.costUsd, event.at, event.billable),
        store,
        () => new Date(event.at)
      );
      if (event.billable) reference.chargeSplit(event.at, credits);
    }
    if (event.billable) costs.push({ at: event.at, credits });

    const actual = await computeAiCreditBalance(
      USER_ID,
      new Date(event.at),
      readers
    );
    const hasPlan = referencePlanAt(history.segments, event.at) != null;
    const expected = hasPlan
      ? reference.balanceAt(event.at)
      : mainBalance(history.segments, history.grants, costs, event.at);
    const actualRaw = actual?.rawCredits ?? null;
    if (
      (expected == null) !== (actualRaw == null) ||
      (expected != null &&
        actualRaw != null &&
        Math.abs(expected - actualRaw) > 1e-3)
    ) {
      mismatches.push(
        `${history.scenario} at day ${(event.at - T0) / DAY}: expected ${expected}, got ${actualRaw}`
      );
    }
    if (history.deployAt === Number.POSITIVE_INFINITY) {
      const main = mainBalance(
        history.segments,
        history.grants,
        costs,
        event.at
      );
      if (
        (main == null) !== (actualRaw == null) ||
        (main != null && actualRaw != null && Math.abs(main - actualRaw) > 1e-3)
      ) {
        mismatches.push(
          `${history.scenario} without splits at day ${(event.at - T0) / DAY}: main ${main}, got ${actualRaw}`
        );
      }
    }
  }
  return mismatches;
}

describe('bought credits as a ledger, against a reference', () => {
  it(`matches the reference over ${HISTORIES} seeded histories`, async () => {
    const failures: string[] = [];
    const covered = new Set<string>();
    for (let seed = 1; seed <= HISTORIES; seed += 1) {
      const history = generate(seed);
      covered.add(history.scenario);
      const mismatches = await replay(history);
      if (mismatches.length > 0) {
        failures.push(`seed ${seed}: ${mismatches[0]}`);
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
    expect([...covered].sort()).toEqual([...SCENARIOS].sort());
  });

  it('keeps a newer pack whole when an older pack paid and then expired', async () => {
    const day = (n: number) => T0 + n * DAY;
    const history: History = {
      scenario: 'monthly',
      segments: [
        {
          kind: 'subscription',
          start: T0,
          end: day(200),
          anchor: T0,
          periodMonths: 1,
          legacy: false,
        },
      ],
      grants: [
        { id: 1, amount: 250, createdAt: day(0), expiresAt: day(90) },
        { id: 2, amount: 250, createdAt: day(50), expiresAt: day(140) },
      ],
      events: [
        { at: day(55), costUsd: 5.5, billable: true },
        { at: day(100), costUsd: 0.01, billable: true },
      ],
      deployAt: Number.NEGATIVE_INFINITY,
    };

    expect(await replay(history)).toEqual([]);
    const ledger: Ledger = {
      grants: history.grants,
      events: [],
      planAt: (t) => planInputsAt(history.segments, t),
    };
    const readers = ledgerReaders(ledger);
    const store = ledgerStore(ledger, readers, serialisingLock());
    await writeAiUsageRow(
      usageRow(5.5, day(55)),
      store,
      () => new Date(day(55))
    );

    expect(ledger.events[0].props).toMatchObject({
      bought_credits: 250,
      bought_credit_grants: { '1': 250 },
    });
    const balance = await computeAiCreditBalance(
      USER_ID,
      new Date(day(100)),
      readers
    );
    expect(balance?.credits).toBe(550);
  });
});

describe('rows recorded before splits existed', () => {
  it(`read exactly as main's balance.ts over ${HISTORIES} seeded histories`, async () => {
    const differences: string[] = [];
    const covered = new Set<string>();
    for (let seed = 1; seed <= HISTORIES; seed += 1) {
      const history = generate(seed);
      covered.add(history.scenario);
      const ledger: Ledger = {
        grants: history.grants,
        events: [],
        planAt: (t) => planInputsAt(history.segments, t),
      };
      const readers = ledgerReaders(ledger);
      for (const event of history.events) {
        const row = usageRow(event.costUsd, event.at, event.billable);
        const paidWithPack =
          referencePlanAt(history.segments, event.at) == null &&
          history.grants.some(
            (g) => g.createdAt <= event.at && event.at < g.expiresAt
          );
        ledger.events.push(
          paidWithPack
            ? { ...row, props: { ...row.props, paid_with: 'bought_credits' } }
            : row
        );
        const when = new Date(event.at);
        const [head, main, headBought, mainBought] = await Promise.all([
          computeAiCreditBalance(USER_ID, when, readers),
          mainComputeAiCreditBalance(USER_ID, when, readers),
          computeAiCreditBalance(USER_ID, when, purchasedCreditsOnly(readers)),
          mainComputeAiCreditBalance(
            USER_ID,
            when,
            mainPurchasedCreditsOnly(readers)
          ),
        ]);
        if (
          JSON.stringify(head) !== JSON.stringify(main) ||
          JSON.stringify(headBought) !== JSON.stringify(mainBought)
        ) {
          differences.push(
            `seed ${seed} ${history.scenario} day ${(event.at - T0) / DAY}: head ${head?.rawCredits}, main ${main?.rawCredits}`
          );
        }
      }
    }
    expect(differences.slice(0, 5)).toEqual([]);
    expect([...covered].sort()).toEqual([...SCENARIOS].sort());
  });
});

describe('settling charges at the same time', () => {
  const planStart = Date.UTC(2026, 5, 1);
  const now = Date.UTC(2026, 5, 10);
  const segments: Segment[] = [
    {
      kind: 'subscription',
      start: planStart,
      end: Date.UTC(2026, 7, 1),
      anchor: planStart,
      periodMonths: 1,
      legacy: false,
    },
  ];

  function slowReaders(ledger: Ledger, random: () => number) {
    const readers = ledgerReaders(ledger);
    const slow =
      <A extends unknown[], R>(read: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        await new Promise((resolve) => setTimeout(resolve, random() * 3));
        return read(...args);
      };
    return {
      ...readers,
      getPlanInputs: slow(readers.getPlanInputs),
      activeGrantsLeft: slow(readers.activeGrantsLeft),
      userCostSplitSince: slow(readers.userCostSplitSince),
    };
  }

  it('charges plan and packs exactly what settling one by one would', async () => {
    const random = mulberry32(42);
    const ledger: Ledger = {
      grants: [
        { id: 1, amount: 250, createdAt: planStart, expiresAt: now + 80 * DAY },
      ],
      events: [usageRow(1, planStart + DAY)],
      planAt: (t) => planInputsAt(segments, t),
    };
    const readers = slowReaders(ledger, random);
    const store = ledgerStore(ledger, readers, serialisingLock());
    const costs = Array.from(
      { length: 30 },
      () => Math.round((random() * 0.15 + 0.05) * 10000) / 10000
    );

    await Promise.all(
      costs.map((cost) =>
        writeAiUsageRow(usageRow(cost, now), store, () => new Date(now))
      )
    );

    const total = costs.reduce((sum, cost) => sum + cost * 100, 0);
    const fromPlan = Math.min(total, 200);
    const fromPacks = Math.min(total - fromPlan, 250);
    const bought = ledger.events.reduce(
      (sum, row) => sum + Number(row.props.bought_credits ?? 0),
      0
    );
    expect(fromPacks).toBeGreaterThan(0);
    expect(bought).toBeCloseTo(fromPacks, 3);
    const afterReset = await computeAiCreditBalance(
      USER_ID,
      new Date(Date.UTC(2026, 6, 2)),
      ledgerReaders(ledger)
    );
    expect(afterReset?.rawCredits).toBeCloseTo(300 + 250 - fromPacks, 3);
  });
});

describe('settling a burst with injected failures', () => {
  const planStart = Date.UTC(2026, 5, 1);
  const now = Date.UTC(2026, 5, 10);
  const segments: Segment[] = [
    {
      kind: 'subscription',
      start: planStart,
      end: Date.UTC(2026, 7, 1),
      anchor: planStart,
      periodMonths: 1,
      legacy: false,
    },
  ];

  it.each([1, 2, 3, 4, 5])(
    'never leaves more credits than the reference (seed %i)',
    async (seed) => {
      const random = mulberry32(seed);
      const consoleError = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const ledger: Ledger = {
        grants: [
          {
            id: 1,
            amount: 250,
            createdAt: planStart,
            expiresAt: now + 30 * DAY,
          },
          {
            id: 2,
            amount: 250,
            createdAt: planStart,
            expiresAt: now + 80 * DAY,
          },
        ],
        events: [usageRow(1, planStart + DAY)],
        planAt: (t) => planInputsAt(segments, t),
      };
      const readers = ledgerReaders(ledger);
      const lock = serialisingLock();
      const store = ledgerStore(ledger, readers, async (userId, run) => {
        if (random() < 0.4) throw new Error('lock timeout');
        await lock(userId, async () => {
          await new Promise((resolve) => setTimeout(resolve, random() * 2));
          await run();
        });
      });
      const costs = Array.from(
        { length: 40 },
        () => Math.round((random() * 0.3 + 0.05) * 10000) / 10000
      );

      await Promise.all(
        costs.map((cost) =>
          writeAiUsageRow(usageRow(cost, now), store, () => new Date(now))
        )
      );

      const reference = new Reference(segments, ledger.grants);
      reference.chargeUnsplit(planStart + DAY, 100);
      for (const cost of costs) reference.chargeSplit(now, cost * 100);
      for (const when of [
        now,
        Date.UTC(2026, 6, 2),
        now + 31 * DAY,
        now + 81 * DAY,
      ]) {
        const actual = await computeAiCreditBalance(
          USER_ID,
          new Date(when),
          readers
        );
        expect(actual?.rawCredits ?? 0).toBeLessThanOrEqual(
          (reference.balanceAt(when) ?? 0) + 1e-6
        );
      }
      expect(
        ledger.events.some((row) => row.props.bought_credits_split_failed)
      ).toBe(true);
      consoleError.mockRestore();
    }
  );
});

describe('a stamp counts against its grant whatever the row time', () => {
  const planStart = Date.UTC(2026, 5, 1);
  const segments: Segment[] = [
    {
      kind: 'subscription',
      start: planStart,
      end: Date.UTC(2026, 7, 1),
      anchor: planStart,
      periodMonths: 1,
      legacy: false,
    },
  ];
  const recordedAt = Date.UTC(2026, 5, 20, 12, 0, 0);
  const packBoughtAt = recordedAt + 3000;

  function ledgerWithPack(): Ledger {
    return {
      grants: [
        {
          id: 1,
          amount: 250,
          createdAt: packBoughtAt,
          expiresAt: packBoughtAt + PACK_LIFE,
        },
      ],
      events: [usageRow(3, planStart + DAY)],
      planAt: (t) => planInputsAt(segments, t),
    };
  }

  it('keeps a pack bought while the call ran charged after two failed splits', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ledger = ledgerWithPack();
    const readers = ledgerReaders(ledger);
    const store = ledgerStore(ledger, readers, async () => {
      throw new Error('lock timeout');
    });

    await writeAiUsageRow(
      usageRow(0.6, recordedAt),
      store,
      () => new Date(packBoughtAt + 1000)
    );

    expect(at(ledger.events[1])).toBe(recordedAt);
    expect(ledger.events[1].props.bought_credit_grants).toEqual({ '1': 60 });
    const afterReset = await computeAiCreditBalance(
      USER_ID,
      new Date(Date.UTC(2026, 6, 2)),
      readers
    );
    expect(afterReset?.rawCredits).toBeCloseTo(300 + 250 - 60, 6);
    vi.restoreAllMocks();
  });

  it('counts a row stamped seconds before its grant was bought', async () => {
    const ledger = ledgerWithPack();
    ledger.events.push({
      ...usageRow(0.6, packBoughtAt - 5000),
      props: {
        ...usageRow(0.6, packBoughtAt - 5000).props,
        bought_credits: 60,
        bought_credit_grants: { '1': 60 },
      },
    });

    const afterReset = await computeAiCreditBalance(
      USER_ID,
      new Date(Date.UTC(2026, 6, 2)),
      ledgerReaders(ledger)
    );

    expect(afterReset?.rawCredits).toBeCloseTo(300 + 250 - 60, 6);
  });
});

describe('the spend guard on the ledger', () => {
  const day = (n: number) => T0 + n * DAY;
  const segments: Segment[] = [
    {
      kind: 'subscription',
      start: T0,
      end: day(200),
      anchor: T0,
      periodMonths: 1,
      legacy: false,
    },
  ];

  async function guardAt(when: number, packPaidBeforeReset: boolean) {
    resetAiSpendClaims();
    const ledger: Ledger = {
      grants: [{ id: 1, amount: 250, createdAt: day(5), expiresAt: day(95) }],
      events: [],
      planAt: (t) => planInputsAt(segments, t),
    };
    const readers = ledgerReaders(ledger);
    const store = ledgerStore(ledger, readers, serialisingLock());
    const settle = (costUsd: number, t: number) =>
      packPaidBeforeReset
        ? writeAiUsageRow(usageRow(costUsd, t), store, () => new Date(t))
        : store.insert(usageRow(costUsd, t));
    await settle(5.5, day(10));
    await settle(3, day(33));
    return assertAiBudget(7, {
      computeBalance: (userId, now) =>
        computeAiCreditBalance(userId, now, readers),
      reader: {
        userRecordedCostSince: vi.fn().mockResolvedValue(0),
        eventCountSince: vi.fn().mockResolvedValue(0),
      },
      sendAlert: vi.fn().mockResolvedValue(undefined),
      now: () => new Date(when),
    });
  }

  it('refuses a subscriber whose pack paid before the reset once the plan is spent', async () => {
    await expect(guardAt(day(34), true)).rejects.toThrow(
      AiCreditsExhaustedError
    );
  });

  it('still admits the same spend recorded before splits existed, as main does', async () => {
    await expect(guardAt(day(34), false)).resolves.toBeUndefined();
  });
});
