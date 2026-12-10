import { vi, type Mock } from 'vitest';

vi.mock('../data_layer', () => ({ getDatabase: vi.fn(() => ({})) }));
vi.mock('../services/events/track', () => ({ track: vi.fn() }));

import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import aiGiftRouter from './AiGiftRouter';
import { InMemoryAiCreditGiftsRepository } from '../data_layer/AiCreditGiftsRepository';
import {
  AI_GIFT_FEEDBACK_EVENT,
  cachedExposure,
  cachedNetworkGrantCount,
  type AiGiftDeps,
} from '../usecases/ai/aiGift/aiGiftDeps';
import {
  AI_GIFT_CLAIMS_CLOSE_AT,
  AI_GIFT_CREDITS_EXPIRE_BY,
  AI_GIFT_CREDITS_PER_CLAIM,
  AI_GIFT_TOTAL_BUDGET_CREDITS,
} from '../lib/claude/aiCredits/gift/giftTerms';
import { ipRateLimitBucket } from '../lib/rateLimit/ipHelpers';
import hmacToken from '../lib/misc/hmacToken';
import { track } from '../services/events/track';
import { computeAiGiftBalance } from '../lib/claude/aiCredits/gift/giftBalance';
import type { AiCreditBalance } from '../lib/claude/aiCredits/balance';
import {
  releaseCreditMarker,
  resetCreditMarkers,
  takeCreditMarker,
} from '../lib/claude/aiCredits/creditPaidUpload/creditConversionMarker';

const trackMock = track as Mock;
const OPENING = new Date('2026-11-25T12:00:00.000Z');
const GRANTS_THAT_FIT =
  AI_GIFT_TOTAL_BUDGET_CREDITS / AI_GIFT_CREDITS_PER_CLAIM;

interface ClaudeDefaultFixture {
  cardsLeft: number;
  stored: Record<string, string> | null;
  latestToggle: string | null;
  planCredits: number | null;
  fails?: boolean;
}

function planBalance(credits: number): AiCreditBalance {
  return {
    rawCredits: credits,
    credits,
    spent: 300 - credits,
    allowance: 300,
    windowStart: new Date('2026-11-01T00:00:00.000Z'),
    windowEnd: new Date('2026-12-01T00:00:00.000Z'),
    resets: 'period',
  };
}

interface Harness {
  url: string;
  gifts: InMemoryAiCreditGiftsRepository;
  claudeDefault: ClaudeDefaultFixture;
  setNow: (date: Date) => void;
  now: () => Date;
  advanceCacheClock: (ms: number) => void;
  setEnabled: (enabled: boolean) => void;
  close: () => Promise<void>;
}

async function startHarness(): Promise<Harness> {
  const gifts = new InMemoryAiCreditGiftsRepository();
  let now = OPENING;
  let enabled = true;
  let cacheClock = 0;
  const exposure = cachedExposure(
    (at) => gifts.exposureCredits(at),
    () => cacheClock
  );
  const networkCounts = cachedNetworkGrantCount(
    (ipHash, at) => gifts.networkGrantCount(ipHash, at),
    () => cacheClock
  );
  const claudeDefault: ClaudeDefaultFixture = {
    cardsLeft: 90,
    stored: null,
    latestToggle: null,
    planCredits: null,
  };
  const giftReaders = () => ({
    isEnabled: async () => enabled,
    findGrant: (userId: number) => gifts.findGrant(userId),
    giftCostSince: (giftId: number, userId: number, since: Date) =>
      gifts.giftCostSince(giftId, userId, since),
    now: () => now,
    planSpent: async () =>
      claudeDefault.planCredits != null && claudeDefault.planCredits <= 0,
    startGrant: async () => null,
  });
  const deps: AiGiftDeps = {
    gifts,
    isEnabled: async () => enabled,
    exposureCredits: (at) => gifts.exposureCredits(at),
    forgetExposure: exposure.forget,
    networkGrantCount: networkCounts,
    now: () => now,
    claudeDefault: {
      remainingMonthlyCards: async () => {
        if (claudeDefault.fails) throw new Error('db down');
        return claudeDefault.cardsLeft;
      },
      storedCardOptions: async () => claudeDefault.stored,
      latestAiToggleEventName: async () => claudeDefault.latestToggle,
      giftReaders,
      budgetDeps: {
        computeBalance: async () =>
          claudeDefault.planCredits == null
            ? null
            : planBalance(claudeDefault.planCredits),
        computeGiftBalance: (userId, at) =>
          computeAiGiftBalance(userId, at, giftReaders()),
        reader: {
          userRecordedCostSince: async () => 0,
          eventCountSince: async () => 0,
        },
        sendAlert: async () => undefined,
        now: () => now,
      },
    },
  };
  const signedIn: express.RequestHandler = (req, res, next) => {
    const user = req.header('x-test-user');
    if (user != null) {
      res.locals.owner = Number(user);
    }
    if (req.header('x-test-paying') === '1') {
      res.locals.subscriber = true;
    }
    if (req.header('x-test-pass') === '1') {
      res.locals.subscriber = true;
      res.locals.passKind = '24h';
      res.locals.anonymousPassId = 77;
    }
    next();
  };
  const requireAuth: express.RequestHandler = (req, res, next) => {
    const user = req.header('x-test-user');
    if (user == null) {
      res.status(401).json({ message: 'Authentication required' });
      return;
    }
    res.locals.owner = Number(user);
    next();
  };
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(aiGiftRouter({ deps, optionalAuth: signedIn, requireAuth }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    gifts,
    claudeDefault,
    setNow: (date) => {
      now = date;
    },
    now: () => now,
    advanceCacheClock: (ms) => {
      cacheClock += ms;
    },
    setEnabled: (value) => {
      enabled = value;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

const DEFAULT_IP = '203.0.113.7';

function headers(user: number | null, ip = DEFAULT_IP) {
  return {
    'content-type': 'application/json',
    'x-forwarded-for': ip,
    ...(user == null ? {} : { 'x-test-user': String(user) }),
  };
}

async function getGift(
  h: Harness,
  user: number | null,
  options: { ip?: string; paying?: boolean; pass?: boolean } = {}
) {
  const res = await fetch(`${h.url}/api/ai/gift`, {
    headers: {
      ...headers(user, options.ip),
      ...(options.paying === true ? { 'x-test-paying': '1' } : {}),
      ...(options.pass === true ? { 'x-test-pass': '1' } : {}),
    },
  });
  return { status: res.status, body: await res.json() };
}

// What an account's first upload the gift pays for does: make its grant,
// keyed to the hashed network the request came from.
async function firstUpload(h: Harness, user: number, ip = DEFAULT_IP) {
  const outcome = await h.gifts.startGrant({
    userId: user,
    credits: AI_GIFT_CREDITS_PER_CLAIM,
    startedAt: h.now(),
    expiresAt: AI_GIFT_CREDITS_EXPIRE_BY,
    ipHash: hmacToken(ipRateLimitBucket(ip)),
  });
  return outcome.ok ? outcome : null;
}

async function claim(h: Harness, user: number | null, ip?: string) {
  const res = await fetch(`${h.url}/api/ai/gift/claim`, {
    method: 'POST',
    headers: headers(user, ip),
    body: '{}',
  });
  return { status: res.status, body: await res.json() };
}

async function answer(h: Harness, user: number, payload: unknown) {
  const res = await fetch(`${h.url}/api/ai/gift/feedback`, {
    method: 'POST',
    headers: headers(user),
    body: JSON.stringify(payload),
  });
  return res.status;
}

function eventsNamed(name: string) {
  return trackMock.mock.calls.filter(([event]) => event === name);
}

let h: Harness;

beforeAll(() => {
  process.env.THE_HASHING_SECRET = 'test-hashing-secret';
});

beforeEach(async () => {
  trackMock.mockClear();
  resetCreditMarkers();
  h = await startHarness();
});

afterEach(async () => {
  await h.close();
});

describe('the gift switched off', () => {
  beforeEach(() => h.setEnabled(false));

  it('is closed for a signed-out visitor and a signed-in account', async () => {
    expect((await getGift(h, null)).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
    expect((await getGift(h, 5)).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
  });

  it('is closed for an account that already holds a grant, without saying it had one', async () => {
    await firstUpload(h, 5);

    expect((await getGift(h, 5)).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
  });
});

describe('a throwaway-email account', () => {
  it('is not offered the gift', async () => {
    h.gifts.disposableEmailUserIds.add(6);

    expect((await getGift(h, 6)).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
  });

  it('is not offered the gift when it pays either', async () => {
    h.gifts.disposableEmailUserIds.add(6);

    expect((await getGift(h, 6, { paying: true })).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
  });

  it('keeps a grant it already holds until that grant ends', async () => {
    await firstUpload(h, 6);
    h.gifts.disposableEmailUserIds.add(6);

    expect((await getGift(h, 6)).body).toMatchObject({
      state: 'claimed',
      hasCredits: true,
    });
  });

  it('gets no grant at its first upload', async () => {
    h.gifts.disposableEmailUserIds.add(6);

    await expect(firstUpload(h, 6)).resolves.toBeNull();
    expect(h.gifts.gifts).toHaveLength(0);
  });

  it('leaves the offer to a signed-out visitor unchanged', async () => {
    h.gifts.disposableEmailUserIds.add(6);

    expect((await getGift(h, null)).body).toMatchObject({
      state: 'open',
      hasCredits: false,
    });
  });
});

describe('GET /api/ai/gift for each kind of account', () => {
  it('offers the gift to a signed-out visitor, who has no credits until they sign up', async () => {
    expect(await getGift(h, null)).toEqual({
      status: 200,
      body: {
        state: 'open',
        credits: 100,
        hasCredits: false,
        validDays: 7,
        endsAt: AI_GIFT_CREDITS_EXPIRE_BY.toISOString(),
        claimsCloseAt: AI_GIFT_CLAIMS_CLOSE_AT.toISOString(),
        feedbackDue: false,
      },
    });
  });

  it('gives a free account with no grant the whole amount while the total has room', async () => {
    expect((await getGift(h, 6)).body).toEqual({
      state: 'open',
      credits: 100,
      hasCredits: true,
      validDays: 7,
      endsAt: AI_GIFT_CREDITS_EXPIRE_BY.toISOString(),
      claimsCloseAt: AI_GIFT_CLAIMS_CLOSE_AT.toISOString(),
      feedbackDue: false,
      claudeDefaultForPdf: false,
      aiBudgetAvailable: true,
      storedPdfSkipsClaude: false,
      monthlyCardsLeft: 90,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
    });
  });

  it('says the next upload can use the credits, the switch starting on, with no cards left this month, and still sends the count', async () => {
    h.claudeDefault.cardsLeft = 0;

    expect((await getGift(h, 6)).body).toMatchObject({
      hasCredits: true,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
      monthlyCardsLeft: 0,
    });
  });

  it('starts the switch off for an account that recorded turning AI off', async () => {
    h.claudeDefault.latestToggle = 'upload_ai_turned_off';

    expect((await getGift(h, 6)).body).toMatchObject({
      nextUploadUsesCredits: true,
      switchOnByDefault: false,
    });
  });

  it.each<[string, Record<string, string> | null, string | null, boolean]>([
    [
      'saved settings with Claude off and no choice',
      { 'claude-ai-flashcards': 'false' },
      null,
      true,
    ],
    [
      'a recorded choice with Claude off',
      { 'claude-ai-flashcards': 'false', 'ai-choice-at': '1762300000' },
      null,
      false,
    ],
    [
      'Claude last toggled off',
      { 'claude-ai-flashcards': 'false' },
      'upload_ai_turned_off',
      false,
    ],
    [
      'Claude last toggled on',
      { 'claude-ai-flashcards': 'false' },
      'upload_ai_turned_on',
      true,
    ],
    ['Claude saved on', { 'claude-ai-flashcards': 'true' }, null, true],
  ])(
    'starts the switch of a free account with credits from %s',
    async (_case, stored, latest, on) => {
      h.claudeDefault.stored = stored;
      h.claudeDefault.latestToggle = latest;

      expect((await getGift(h, 6)).body).toMatchObject({
        hasCredits: true,
        nextUploadUsesCredits: true,
        switchOnByDefault: on,
      });
    }
  );

  it('starts the switch on for an account that holds a grant and has saved settings with Claude off and no choice', async () => {
    await firstUpload(h, 5);
    h.claudeDefault.stored = { 'claude-ai-flashcards': 'false' };

    expect((await getGift(h, 5)).body).toMatchObject({
      state: 'claimed',
      hasCredits: true,
      switchOnByDefault: true,
    });
  });

  it('starts the switch off, whatever was saved, while a gift conversion runs', async () => {
    h.claudeDefault.stored = { 'claude-ai-flashcards': 'false' };
    takeCreditMarker(6);

    expect((await getGift(h, 6)).body).toMatchObject({
      nextUploadUsesCredits: false,
      switchOnByDefault: false,
    });
  });

  it('starts the switch off, whatever was saved, once the gift credits are spent', async () => {
    await firstUpload(h, 5);
    h.claudeDefault.stored = { 'claude-ai-flashcards': 'false' };
    h.gifts.spend.push({ giftId: 1, userId: 5, costUsd: 5, at: OPENING });

    expect((await getGift(h, 5)).body).toMatchObject({
      credits: 0,
      hasCredits: false,
      switchOnByDefault: false,
    });
  });

  it('never starts the switch on for a paying account that holds a grant, whatever was saved', async () => {
    await firstUpload(h, 5);
    h.claudeDefault.stored = { 'claude-ai-flashcards': 'false' };

    expect((await getGift(h, 5, { paying: true })).body).toMatchObject({
      hasCredits: false,
      nextUploadUsesCredits: false,
      switchOnByDefault: false,
    });
  });

  it('reads no network count for an account that holds a grant', async () => {
    await firstUpload(h, 5);
    const count = vi.spyOn(h.gifts, 'networkGrantCount');

    await getGift(h, 5);
    expect(count).not.toHaveBeenCalled();
  });

  it('reads the network count for signed-out page views at most once every 30 seconds per network', async () => {
    const count = vi.spyOn(h.gifts, 'networkGrantCount');

    await getGift(h, null);
    await getGift(h, null);
    await getGift(h, 6);
    expect(count).toHaveBeenCalledTimes(1);

    h.advanceCacheClock(30_001);
    await getGift(h, null);
    expect(count).toHaveBeenCalledTimes(2);
  });

  it('runs no exposure scan for the next-upload answers of an account with no grant', async () => {
    const exposure = vi.spyOn(h.gifts, 'exposureCredits');

    await getGift(h, 6);

    expect(exposure).toHaveBeenCalledTimes(1);
  });

  it('offers nothing to a signed-out pass holder, who pays through the pass', async () => {
    expect((await getGift(h, null, { pass: true })).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
  });

  it('shows a grant made at a first upload but never used as the whole amount with no clock running', async () => {
    await firstUpload(h, 5);

    expect((await getGift(h, 5)).body).toMatchObject({
      state: 'claimed',
      credits: 100,
      hasCredits: true,
      firstUsed: false,
      expiresAt: AI_GIFT_CREDITS_EXPIRE_BY.toISOString(),
      validDays: 7,
    });
  });

  it('shows what is left of a grant in use, and when its seven days end', async () => {
    await firstUpload(h, 5);
    await h.gifts.markFirstUse(
      1,
      OPENING,
      new Date('2026-12-02T12:00:00.000Z')
    );
    h.gifts.spend.push({ giftId: 1, userId: 5, costUsd: 0.3, at: OPENING });

    expect((await getGift(h, 5)).body).toMatchObject({
      state: 'claimed',
      credits: 70,
      hasCredits: true,
      firstUsed: true,
      expiresAt: '2026-12-02T12:00:00.000Z',
    });
  });

  it('closes a grant seven days after its first AI call', async () => {
    await firstUpload(h, 5);
    await h.gifts.markFirstUse(
      1,
      OPENING,
      new Date('2026-12-02T12:00:00.000Z')
    );
    h.setNow(new Date('2026-12-02T12:00:00.000Z'));

    expect((await getGift(h, 5)).body).toEqual({
      state: 'closed',
      feedbackDue: false,
      hadGift: true,
    });
  });

  it('closes every grant at the end of the gift, used or not', async () => {
    await firstUpload(h, 5);
    h.setNow(AI_GIFT_CREDITS_EXPIRE_BY);

    expect((await getGift(h, 5)).body).toEqual({
      state: 'closed',
      feedbackDue: false,
      hadGift: true,
    });
  });

  it('tells a paying account whose grant has ended that it had its gift', async () => {
    await firstUpload(h, 5);
    h.setNow(AI_GIFT_CREDITS_EXPIRE_BY);

    expect((await getGift(h, 5, { paying: true })).body).toEqual({
      state: 'closed',
      feedbackDue: false,
      hadGift: true,
    });
  });

  it('shows a paying account with a spent grant the same no-credits grant as a free one', async () => {
    await firstUpload(h, 5);
    h.gifts.spend.push({ giftId: 1, userId: 5, costUsd: 5, at: OPENING });

    expect((await getGift(h, 5, { paying: true })).body).toMatchObject({
      state: 'claimed',
      credits: 0,
      hasCredits: false,
    });
  });

  it('keeps a first-round grant closed while the holiday round is open, says the account had its gift, makes it no second one, and counts it at its cost', async () => {
    const firstRoundEnd = new Date('2026-12-04T22:00:00.000Z');
    await h.gifts.startGrant({
      userId: 5,
      credits: AI_GIFT_CREDITS_PER_CLAIM,
      startedAt: new Date('2026-11-30T10:00:00.000Z'),
      expiresAt: firstRoundEnd,
      ipHash: null,
    });
    h.gifts.spend.push({
      giftId: 1,
      userId: 5,
      costUsd: 0.4,
      at: new Date('2026-12-01T10:00:00.000Z'),
    });
    const holidayRound = new Date('2026-12-05T10:00:00.000Z');
    h.setNow(holidayRound);

    expect((await getGift(h, 5)).body).toEqual({
      state: 'closed',
      feedbackDue: true,
      hadGift: true,
    });
    expect((await getGift(h, 6)).body.state).toBe('open');
    expect(await firstUpload(h, 5)).toMatchObject({ created: false });
    expect(h.gifts.gifts).toHaveLength(1);
    expect(await h.gifts.exposureCredits(holidayRound)).toBeCloseTo(40, 5);
  });

  it('shows a used-up grant as having no credits', async () => {
    await firstUpload(h, 5);
    h.gifts.spend.push({ giftId: 1, userId: 5, costUsd: 5, at: OPENING });

    expect((await getGift(h, 5)).body).toMatchObject({
      state: 'claimed',
      credits: 0,
      hasCredits: false,
    });
  });

  it('shows a paying account that holds a grant its credits, but never as credits the offer spends', async () => {
    await firstUpload(h, 5);

    expect((await getGift(h, 5, { paying: true })).body).toMatchObject({
      state: 'claimed',
      credits: 100,
      hasCredits: false,
    });
  });

  it('offers a paying account with no grant nothing, since its plan pays', async () => {
    expect((await getGift(h, 5, { paying: true })).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
  });

  it('closes for everyone without a grant once new grants stop', async () => {
    h.setNow(AI_GIFT_CLAIMS_CLOSE_AT);

    expect((await getGift(h, null)).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
    expect((await getGift(h, 8)).body).toEqual({
      state: 'closed',
      feedbackDue: false,
    });
  });
});

describe('POST /api/ai/gift/claim, kept for pages opened before the claim step went', () => {
  it('needs an account', async () => {
    const res = await claim(h, null);

    expect(res.status).toBe(401);
    expect(h.gifts.gifts).toEqual([]);
  });

  it('answers an account whose grant has ended with the same closed status as GET', async () => {
    await firstUpload(h, 5);
    h.setNow(AI_GIFT_CREDITS_EXPIRE_BY);

    const res = await claim(h, 5);

    expect(res.body).toEqual({
      state: 'closed',
      feedbackDue: false,
      hadGift: true,
    });
  });

  it('answers with the account status and makes no grant', async () => {
    const res = await claim(h, 5);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'open', hasCredits: true });
    expect(h.gifts.gifts).toEqual([]);
    expect(eventsNamed('ai_gift_claimed')).toEqual([]);
  });
});

describe('the gift total and the per-network limit', () => {
  it('makes one grant when two first uploads of one account arrive together', async () => {
    const [first, second] = await Promise.all([
      firstUpload(h, 5),
      firstUpload(h, 5),
    ]);

    expect(h.gifts.gifts).toHaveLength(1);
    expect([first?.created, second?.created].sort()).toEqual([false, true]);
  });

  it('never grants past the total, even when first uploads arrive together', async () => {
    const uploads = Array.from({ length: GRANTS_THAT_FIT + 20 }, (_, i) =>
      firstUpload(h, 1000 + i, `10.0.${Math.floor(i / 200)}.${i % 200}`)
    );

    const results = await Promise.all(uploads);

    expect(results.filter((r) => r != null)).toHaveLength(GRANTS_THAT_FIT);
    expect(await h.gifts.exposureCredits(OPENING)).toBe(
      AI_GIFT_TOTAL_BUDGET_CREDITS
    );
  });

  it('takes the offer away from everyone without a grant once the total is full', async () => {
    for (let i = 0; i < GRANTS_THAT_FIT; i += 1) {
      await firstUpload(h, 2000 + i, `10.1.${Math.floor(i / 3)}.1`);
    }

    expect((await getGift(h, null)).body).toEqual({
      state: 'full',
      feedbackDue: false,
    });
    expect((await getGift(h, 6)).body.state).toBe('full');
    expect((await getGift(h, 2000)).body).toMatchObject({
      state: 'claimed',
      hasCredits: true,
    });
  });

  it('frees the unspent credits of expired grants, but keeps what they spent', async () => {
    for (let i = 0; i < GRANTS_THAT_FIT; i += 1) {
      await firstUpload(h, 3000 + i, `10.2.${Math.floor(i / 3)}.1`);
    }
    const weekLater = new Date('2026-12-02T12:00:00.000Z');
    await h.gifts.markFirstUse(1, OPENING, weekLater);
    await h.gifts.markFirstUse(2, OPENING, weekLater);
    h.gifts.spend.push({ giftId: 1, userId: 3000, costUsd: 0.6, at: OPENING });
    h.setNow(weekLater);

    expect(await h.gifts.exposureCredits(weekLater)).toBeCloseTo(
      AI_GIFT_TOTAL_BUDGET_CREDITS - 200 + 60,
      5
    );
    expect(await firstUpload(h, 4000, '10.9.9.9')).not.toBeNull();
  });

  it('counts a grant that in-flight calls took past 100 at what it cost', async () => {
    for (let i = 0; i < GRANTS_THAT_FIT - 1; i += 1) {
      await firstUpload(h, 5000 + i, `10.3.${Math.floor(i / 3)}.1`);
    }
    h.gifts.spend.push({ giftId: 1, userId: 5000, costUsd: 1.3, at: OPENING });

    expect(await firstUpload(h, 6000, '10.8.8.8')).toBeNull();
  });

  it('stores a keyed hash of the network, never the address', async () => {
    await firstUpload(h, 5, '198.51.100.23');

    const stored = h.gifts.gifts[0].ipHash;
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toContain('198.51.100.23');
  });

  it('caps a network at three grants a day, and stops offering the gift there', async () => {
    const ip = '192.0.2.44';
    for (const user of [1, 2, 3]) {
      expect(await firstUpload(h, user, ip)).not.toBeNull();
    }

    expect(await firstUpload(h, 4, ip)).toBeNull();
    expect((await getGift(h, 4, { ip })).body.state).toBe('full');
    expect((await getGift(h, null, { ip })).body).toEqual({
      state: 'full',
      feedbackDue: false,
    });
    expect(await firstUpload(h, 4, '192.0.2.45')).not.toBeNull();

    h.setNow(new Date(OPENING.getTime() + 24 * 60 * 60 * 1000 + 1));
    expect(await firstUpload(h, 6, ip)).not.toBeNull();
  });

  it('counts an IPv6 /64 as one network', async () => {
    for (const [user, suffix] of [
      [1, '1'],
      [2, '2'],
      [3, '3'],
    ] as const) {
      await firstUpload(h, user, `2001:db8:aa:bb::${suffix}`);
    }

    expect(await firstUpload(h, 4, '2001:db8:aa:bb::ffff')).toBeNull();
  });
});

describe('what the next upload would get, answered by the upload rule', () => {
  beforeEach(async () => {
    await firstUpload(h, 5);
  });

  const next = async (paying = false) => (await getGift(h, 5, { paying })).body;

  it('says the gift is in use while a conversion holds the account marker', async () => {
    const marker = takeCreditMarker(5);

    expect((await next()).inUse).toBe(true);
    releaseCreditMarker(marker);
    expect((await next()).inUse).toBe(false);
  });

  it('turns Claude on, with budget, for an account with no plan whose gift pays and that never chose', async () => {
    expect(await next()).toMatchObject({
      claudeDefaultForPdf: true,
      aiBudgetAvailable: true,
      storedPdfSkipsClaude: false,
      monthlyCardsLeft: 90,
    });
  });

  it('turns Claude on for a PDF with no cards left this month while the gift pays', async () => {
    h.claudeDefault.cardsLeft = 0;

    expect(await next()).toMatchObject({
      claudeDefaultForPdf: true,
      monthlyCardsLeft: 0,
    });
  });

  it('keeps the default for a paying account with plan credits left', async () => {
    h.claudeDefault.planCredits = 120;

    expect(await next(true)).toMatchObject({
      claudeDefaultForPdf: true,
      aiBudgetAvailable: true,
    });
  });

  it('has no budget for a paying account whose plan credits are spent, gift or not', async () => {
    h.claudeDefault.planCredits = 0;

    expect(await next(true)).toMatchObject({
      claudeDefaultForPdf: true,
      aiBudgetAvailable: false,
    });
  });

  it('records no exhausted event when the status is read for a paying account with spent plan credits', async () => {
    h.claudeDefault.planCredits = 0;

    await next(true);
    await new Promise((resolve) => setImmediate(resolve));

    expect(eventsNamed('ai_credits_exhausted')).toEqual([]);
  });

  it.each([
    ['nothing saved', null, false],
    ['two PDF pages per card saved', { 'pdf-page-pairs': 'true' }, true],
    ['PDF processing off saved', { 'process-pdfs': 'false' }, true],
  ])(
    'says whether the account’s saved options keep a PDF from Claude, with %s',
    async (_case, stored, skips) => {
      h.claudeDefault.stored = stored;

      expect((await next()).storedPdfSkipsClaude).toBe(skips);
    }
  );

  it('is off once the account recorded turning AI off', async () => {
    h.claudeDefault.latestToggle = 'upload_ai_turned_off';

    expect((await next()).claudeDefaultForPdf).toBe(false);
  });

  it('is off while a gift conversion runs', async () => {
    takeCreditMarker(5);

    expect(await next()).toMatchObject({
      claudeDefaultForPdf: false,
      inUse: true,
    });
  });

  it('has neither the default nor budget once an account with no plan used up its gift', async () => {
    h.gifts.spend.push({ giftId: 1, userId: 5, costUsd: 5, at: OPENING });

    expect(await next()).toMatchObject({
      credits: 0,
      claudeDefaultForPdf: false,
      aiBudgetAvailable: false,
    });
  });

  it('is unknown, never on, when the reads fail', async () => {
    h.claudeDefault.fails = true;

    expect(await next()).toMatchObject({
      claudeDefaultForPdf: null,
      aiBudgetAvailable: null,
      monthlyCardsLeft: null,
    });
  });
});

describe('the one question after a gift-funded conversion', () => {
  beforeEach(async () => {
    await firstUpload(h, 5);
  });

  it('is not due before the gift paid for anything', async () => {
    expect((await getGift(h, 5)).body.feedbackDue).toBe(false);
  });

  it('is due once gift credits paid for a conversion, and the balance shows the spend', async () => {
    h.gifts.spend.push({ giftId: 1, userId: 5, costUsd: 0.37, at: OPENING });

    expect((await getGift(h, 5)).body).toEqual({
      state: 'claimed',
      credits: 63,
      hasCredits: true,
      expiresAt: AI_GIFT_CREDITS_EXPIRE_BY.toISOString(),
      firstUsed: false,
      validDays: 7,
      endsAt: AI_GIFT_CREDITS_EXPIRE_BY.toISOString(),
      feedbackDue: true,
      inUse: false,
      claudeDefaultForPdf: true,
      aiBudgetAvailable: true,
      storedPdfSkipsClaude: false,
      monthlyCardsLeft: 90,
      nextUploadUsesCredits: true,
      switchOnByDefault: true,
    });
  });

  it('stores one answer when two arrive together', async () => {
    h.gifts.spend.push({ giftId: 1, userId: 5, costUsd: 0.37, at: OPENING });

    const statuses = await Promise.all([
      answer(h, 5, { answer: 'yes' }),
      answer(h, 5, { answer: 'no', comment: 'second' }),
    ]);

    expect([...statuses].sort()).toEqual([204, 409]);
    expect(eventsNamed(AI_GIFT_FEEDBACK_EVENT)).toHaveLength(1);
    expect(h.gifts.gifts[0].feedbackAnsweredAt).toEqual(OPENING);
  });

  it('charges the gift for a call Claude refused', async () => {
    h.gifts.spend.push({
      giftId: 1,
      userId: 5,
      costUsd: 0.2,
      at: OPENING,
      billable: false,
    });

    expect((await getGift(h, 5)).body.credits).toBe(80);
  });

  it('records the answer once and stops asking', async () => {
    h.gifts.spend.push({ giftId: 1, userId: 5, costUsd: 0.37, at: OPENING });

    expect(await answer(h, 5, { answer: 'yes' })).toBe(204);
    expect(await answer(h, 5, { answer: 'no', comment: 'again' })).toBe(409);
    expect((await getGift(h, 5)).body.feedbackDue).toBe(false);
    expect(eventsNamed(AI_GIFT_FEEDBACK_EVENT)).toEqual([
      [
        AI_GIFT_FEEDBACK_EVENT,
        expect.objectContaining({
          userId: 5,
          props: expect.objectContaining({ answer: 'yes', gift_id: 1 }),
        }),
      ],
    ]);
  });

  it('strips markup from a no comment and cuts it to 500 characters', async () => {
    const comment = `<script>alert(1)</script><b>too</b> ${'x'.repeat(600)}`;

    expect(await answer(h, 5, { answer: 'no', comment })).toBe(204);

    const [[, options]] = eventsNamed(AI_GIFT_FEEDBACK_EVENT);
    const stored = options.props.comment as string;
    expect(stored.startsWith('too x')).toBe(true);
    expect(stored).not.toContain('<');
    expect(stored).not.toContain('alert');
    expect(Array.from(stored).length).toBeLessThanOrEqual(500);
  });

  it('keeps a long comment within what the events sink accepts', async () => {
    const comment = '"\\'.repeat(400);

    await answer(h, 5, { answer: 'no', comment });

    const [[, options]] = eventsNamed(AI_GIFT_FEEDBACK_EVENT);
    expect(JSON.stringify(options.props).length).toBeLessThanOrEqual(1024);
  });

  it('drops a comment sent with a yes', async () => {
    await answer(h, 5, { answer: 'yes', comment: 'hello' });

    const [[, options]] = eventsNamed(AI_GIFT_FEEDBACK_EVENT);
    expect(Object.keys(options.props)).not.toContain('comment');
  });

  it('refuses an answer outside yes, no and dismissed', async () => {
    expect(await answer(h, 5, { answer: 'maybe' })).toBe(400);
  });

  it('refuses an account that never claimed the gift', async () => {
    expect(await answer(h, 77, { answer: 'yes' })).toBe(403);
  });
});

describe('cachedExposure', () => {
  it('reads exposure at most once every 30 seconds on the status path', async () => {
    let clock = 0;
    const read = vi.fn(async () => 42);
    const cache = cachedExposure(read, () => clock);

    await cache.exposureCredits(OPENING);
    clock = 29_999;
    await cache.exposureCredits(OPENING);
    expect(read).toHaveBeenCalledTimes(1);

    clock = 30_001;
    await cache.exposureCredits(OPENING);
    expect(read).toHaveBeenCalledTimes(2);

    cache.forget();
    await cache.exposureCredits(OPENING);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
