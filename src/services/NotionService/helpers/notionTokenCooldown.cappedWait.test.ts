import { vi } from 'vitest';

import { NotionTokenCooldowns } from './notionTokenCooldown';

describe('NotionTokenCooldowns capped wait', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps the hold for other callers when one caller stops at its cap', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const cooldown = cooldowns.forToken('shared-token');
    cooldown.holdFor(60_000, '[test]');

    const wait = cooldown.waitUntilClear(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await wait).toBe(5_000);

    expect(cooldowns.size).toBe(1);
    expect(cooldown.remainingMs()).toBe(55_000);
  });

  it('bounds each call, not the request: three calls in a row wait 5s each', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const cooldown = cooldowns.forToken('shared-token');
    cooldown.holdFor(60_000, '[test]');

    const waits: number[] = [];
    for (let call = 0; call < 3; call++) {
      const wait = cooldown.waitUntilClear(5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      waits.push(await wait);
    }

    expect(waits).toEqual([5_000, 5_000, 5_000]);
    expect(cooldown.remainingMs()).toBe(45_000);
  });

  it('clears the hold once its deadline passes', async () => {
    const cooldowns = new NotionTokenCooldowns();
    const cooldown = cooldowns.forToken('shared-token');
    cooldown.holdFor(3_000, '[test]');

    const wait = cooldown.waitUntilClear(60_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await wait).toBe(3_000);

    expect(cooldowns.size).toBe(0);
  });
});
