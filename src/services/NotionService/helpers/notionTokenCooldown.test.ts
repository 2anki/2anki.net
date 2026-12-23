import { vi } from 'vitest';

import { NotionTokenCooldowns } from './notionTokenCooldown';

async function finishTime(wait: Promise<void>): Promise<number> {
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
      cooldowns.forToken('a').waitUntilClear()
    );

    expect(finishedAt - start).toBe(0);
  });

  it('holds every call on the token until the Retry-After deadline', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(5_000, '[withRetry:test]');

    const finishes = await Promise.all([
      finishTime(cooldowns.forToken('a').waitUntilClear()),
      finishTime(cooldowns.forToken('a').waitUntilClear()),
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
      cooldowns.forToken('b').waitUntilClear()
    );

    expect(finishedAt - start).toBe(0);
  });

  it('keeps the later deadline when a shorter Retry-After arrives', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(10_000, '[withRetry:test]');
    cooldowns.forToken('a').holdFor(2_000, '[withRetry:test]');

    const finishedAt = await finishTime(
      cooldowns.forToken('a').waitUntilClear()
    );

    expect(finishedAt - start).toBe(10_000);
  });

  it('waits again when the deadline moves while a call waits', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const start = Date.now();
    cooldowns.forToken('a').holdFor(2_000, '[withRetry:test]');
    const wait = cooldowns.forToken('a').waitUntilClear();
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
      cooldowns.forToken('a').waitUntilClear()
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

    await finishTime(cooldowns.forToken('a').waitUntilClear());

    expect(cooldowns.size).toBe(0);
  });

  it.each([undefined, ''])(
    'shares nothing between wrappers built without a token (%j)',
    async (token) => {
      const cooldowns = new NotionTokenCooldowns();
      const start = Date.now();
      cooldowns.forToken(token).holdFor(5_000, '[withRetry:test]');

      const finishedAt = await finishTime(
        cooldowns.forToken(token).waitUntilClear()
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
});
