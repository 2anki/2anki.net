import { vi } from 'vitest';

import {
  MAX_HOLD_MS,
  NotionTokenCooldowns,
  parseNotionHold,
} from './notionTokenCooldown';

const KEY = 'a'.repeat(64);

async function finishTime(wait: Promise<unknown>): Promise<number> {
  let finishedAt = -1;
  const tracked = wait.then(() => {
    finishedAt = Date.now();
  });
  await vi.advanceTimersByTimeAsync(120_000);
  await tracked;
  return finishedAt;
}

describe('NotionTokenCooldowns', () => {
  let info: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('lets a call through at once when the token has no cooldown', async () => {
    const cooldowns = new NotionTokenCooldowns();

    const start = Date.now();

    const finishedAt = await finishTime(
      cooldowns.forToken('a').waitUntilClear(MAX_HOLD_MS)
    );

    expect(finishedAt - start).toBe(0);
  });

  it('holds every call on the token until the Retry-After deadline', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(5_000, '[withRetry:test]');

    const finishes = await Promise.all([
      finishTime(cooldowns.forToken('a').waitUntilClear(MAX_HOLD_MS)),
      finishTime(cooldowns.forToken('a').waitUntilClear(MAX_HOLD_MS)),
    ]);

    expect(finishes.map((finishedAt) => finishedAt - start)).toEqual([
      5_000, 5_000,
    ]);
  });

  it('does not hold calls made with another token', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(5_000, '[withRetry:test]');

    const finishedAt = await finishTime(
      cooldowns.forToken('b').waitUntilClear(MAX_HOLD_MS)
    );

    expect(finishedAt - start).toBe(0);
  });

  it('keeps the later deadline when a shorter Retry-After arrives', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(10_000, '[withRetry:test]');
    cooldowns.forToken('a').holdFor(2_000, '[withRetry:test]');

    const finishedAt = await finishTime(
      cooldowns.forToken('a').waitUntilClear(MAX_HOLD_MS)
    );

    expect(finishedAt - start).toBe(10_000);
  });

  it('waits again when the deadline moves while a call waits', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(2_000, '[withRetry:test]');
    const wait = cooldowns.forToken('a').waitUntilClear(MAX_HOLD_MS);
    await vi.advanceTimersByTimeAsync(1_000);
    cooldowns.forToken('a').holdFor(4_000, '[withRetry:test]');

    const finishedAt = await finishTime(wait);

    expect(finishedAt - start).toBe(5_000);
  });

  it('holds for at most 60 seconds whatever Notion asks', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(600_000, '[withRetry:test]');

    const finishedAt = await finishTime(
      cooldowns.forToken('a').waitUntilClear(MAX_HOLD_MS)
    );

    expect(finishedAt - start).toBe(60_000);
  });

  it('forgets a token once its deadline has passed', async () => {
    const cooldowns = new NotionTokenCooldowns();
    cooldowns.forToken('a').holdFor(1_000, '[withRetry:test]');
    cooldowns.forToken('b').holdFor(1_000, '[withRetry:test]');
    await vi.advanceTimersByTimeAsync(1_000);

    cooldowns.forToken('c').holdFor(1_000, '[withRetry:test]');

    expect(cooldowns.size).toBe(1);
  });

  it('forgets the token a waiting call cleared', async () => {
    const cooldowns = new NotionTokenCooldowns();
    cooldowns.forToken('a').holdFor(1_000, '[withRetry:test]');

    await finishTime(cooldowns.forToken('a').waitUntilClear(MAX_HOLD_MS));

    expect(cooldowns.size).toBe(0);
  });

  it.each([undefined, ''])(
    'shares nothing between wrappers built without a token (%j)',
    async (token) => {
      const cooldowns = new NotionTokenCooldowns();
      const start = Date.now();
      cooldowns.forToken(token).holdFor(5_000, '[withRetry:test]');

      const finishedAt = await finishTime(
        cooldowns.forToken(token).waitUntilClear(MAX_HOLD_MS)
      );

      expect(finishedAt - start).toBe(0);
      expect(cooldowns.size).toBe(0);
    }
  );

  it('logs the hold under the call tag without the token', () => {
    const cooldowns = new NotionTokenCooldowns();

    cooldowns
      .forToken('secret_abc123')
      .holdFor(30_000, '[withRetry:blocks.children.list]');

    expect(info).toHaveBeenCalledWith(
      '[withRetry:blocks.children.list] holding calls on this Notion connection for 30000ms'
    );
    expect(JSON.stringify(info.mock.calls)).not.toContain('secret_abc123');
  });

  it('logs nothing when the deadline does not move', () => {
    const cooldowns = new NotionTokenCooldowns();
    cooldowns.forToken('a').holdFor(10_000, '[withRetry:test]');
    info.mockClear();

    cooldowns.forToken('a').holdFor(2_000, '[withRetry:test]');

    expect(info).not.toHaveBeenCalled();
  });

  it.each([Number.NaN, -1, 0, Number.POSITIVE_INFINITY])(
    'ignores a hold of %d ms',
    async (ms) => {
      const cooldowns = new NotionTokenCooldowns();
      const start = Date.now();

      cooldowns.forToken('a').holdFor(ms, '[withRetry:test]');
      const finishedAt = await finishTime(
        cooldowns.forToken('a').waitUntilClear(MAX_HOLD_MS)
      );

      expect(cooldowns.size).toBe(0);
      expect(finishedAt - start).toBe(0);
    }
  );

  it('stops waiting at the caller cap even while the deadline keeps moving', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(4_000, '[withRetry:test]');
    const wait = cooldowns.forToken('a').waitUntilClear(5_000);
    await vi.advanceTimersByTimeAsync(3_000);
    cooldowns.forToken('a').holdFor(10_000, '[withRetry:test]');

    const finishedAt = await finishTime(wait);

    expect(finishedAt - start).toBe(5_000);
    expect(await wait).toBe(5_000);
  });

  it('tells listeners the hashed key and deadline of a new hold, never the token', () => {
    const cooldowns = new NotionTokenCooldowns();
    const heard: unknown[] = [];
    cooldowns.onHold((hold) => heard.push(hold));
    const start = Date.now();

    cooldowns.forToken('secret_abc123').holdFor(30_000, '[withRetry:test]');
    cooldowns.forToken('secret_abc123').holdFor(1_000, '[withRetry:test]');

    expect(heard).toEqual([
      {
        key: expect.stringMatching(/^[0-9a-f]{64}$/),
        deadline: start + 30_000,
      },
    ]);
    expect(JSON.stringify(heard)).not.toContain('secret_abc123');
  });

  it('holds the token for a relayed hold without telling listeners again', async () => {
    const source = new NotionTokenCooldowns();
    const target = new NotionTokenCooldowns();
    let relayed: unknown = null;
    source.onHold((hold) => {
      relayed = hold;
    });
    const listener = vi.fn();
    target.onHold(listener);
    const start = Date.now();

    source.forToken('shared').holdFor(8_000, '[withRetry:test]');
    target.applyRelayedHold(relayed);
    const finishedAt = await finishTime(
      target.forToken('shared').waitUntilClear(MAX_HOLD_MS)
    );

    expect(finishedAt - start).toBe(8_000);
    expect(listener).not.toHaveBeenCalled();
  });

  it('lists the holds still running so a new process can pick them up', async () => {
    const cooldowns = new NotionTokenCooldowns();
    cooldowns.applyRelayedHold({ key: KEY, deadline: Date.now() + 2_000 });
    cooldowns.applyRelayedHold({
      key: 'b'.repeat(64),
      deadline: Date.now() + 500,
    });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(cooldowns.liveHolds()).toEqual([
      { key: KEY, deadline: Date.now() + 1_000 },
    ]);
  });
});

describe('parseNotionHold', () => {
  const now = 1_000_000;

  it('accepts a hashed key with a deadline in the next minute', () => {
    expect(parseNotionHold({ key: KEY, deadline: now + 5_000 }, now)).toEqual({
      key: KEY,
      deadline: now + 5_000,
    });
  });

  it('caps a deadline past one minute at one minute', () => {
    expect(parseNotionHold({ key: KEY, deadline: now + 900_000 }, now)).toEqual(
      { key: KEY, deadline: now + 60_000 }
    );
  });

  it.each([
    ['no object', null],
    ['a raw token as key', { key: 'secret_abc123', deadline: now + 5_000 }],
    ['an uppercase key', { key: 'A'.repeat(64), deadline: now + 5_000 }],
    ['a short key', { key: 'a'.repeat(63), deadline: now + 5_000 }],
    ['a string deadline', { key: KEY, deadline: String(now + 5_000) }],
    ['a NaN deadline', { key: KEY, deadline: Number.NaN }],
    ['an infinite deadline', { key: KEY, deadline: Number.POSITIVE_INFINITY }],
    ['a past deadline', { key: KEY, deadline: now - 1 }],
    ['a deadline of now', { key: KEY, deadline: now }],
  ])('refuses %s', (_label, value) => {
    expect(parseNotionHold(value, now)).toBeNull();
  });
});
