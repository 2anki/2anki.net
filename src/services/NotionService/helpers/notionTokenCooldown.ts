import { createHash } from 'node:crypto';

export const MAX_HOLD_MS = 60_000;

const TOKEN_KEY_PATTERN = /^[0-9a-f]{64}$/;

export interface NotionHold {
  key: string;
  deadline: number;
}

export interface NotionRateLimitCooldown {
  remainingMs(): number;
  waitUntilClear(maxWaitMs: number): Promise<number>;
  holdFor(ms: number, logTag: string): void;
}

type HoldListener = (hold: NotionHold) => void;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tokenKey(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function parseNotionHold(
  value: unknown,
  now: number
): NotionHold | null {
  if (value == null || typeof value !== 'object') {
    return null;
  }
  const { key, deadline } = value as { key?: unknown; deadline?: unknown };
  if (typeof key !== 'string' || !TOKEN_KEY_PATTERN.test(key)) {
    return null;
  }
  if (typeof deadline !== 'number' || !Number.isFinite(deadline)) {
    return null;
  }
  if (deadline <= now) {
    return null;
  }
  return { key, deadline: Math.min(deadline, now + MAX_HOLD_MS) };
}

const NO_COOLDOWN: NotionRateLimitCooldown = {
  remainingMs: () => 0,
  waitUntilClear: async () => 0,
  holdFor: () => undefined,
};

export class NotionTokenCooldowns {
  private readonly deadlines = new Map<string, number>();

  private readonly listeners = new Set<HoldListener>();

  forToken(token: string | undefined): NotionRateLimitCooldown {
    if (token == null || token === '') {
      return NO_COOLDOWN;
    }
    const key = tokenKey(token);
    return {
      remainingMs: () => this.remainingMs(key),
      waitUntilClear: (maxWaitMs) => this.waitUntilClear(key, maxWaitMs),
      holdFor: (ms, logTag) => this.holdFor(key, ms, logTag),
    };
  }

  get size(): number {
    return this.deadlines.size;
  }

  clear(): void {
    this.deadlines.clear();
  }

  onHold(listener: HoldListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  applyRelayedHold(message: unknown): NotionHold | null {
    const now = Date.now();
    const hold = parseNotionHold(message, now);
    if (hold == null) {
      return null;
    }
    this.dropExpired(now);
    if (hold.deadline <= (this.deadlines.get(hold.key) ?? 0)) {
      return null;
    }
    this.deadlines.set(hold.key, hold.deadline);
    return hold;
  }

  liveHolds(): NotionHold[] {
    this.dropExpired(Date.now());
    return [...this.deadlines].map(([key, deadline]) => ({ key, deadline }));
  }

  private liveDeadline(key: string): number | null {
    const deadline = this.deadlines.get(key);
    if (deadline == null) {
      return null;
    }
    if (deadline <= Date.now()) {
      this.deadlines.delete(key);
      return null;
    }
    return deadline;
  }

  private remainingMs(key: string): number {
    const deadline = this.liveDeadline(key);
    return deadline == null ? 0 : deadline - Date.now();
  }

  private async waitUntilClear(
    key: string,
    maxWaitMs: number
  ): Promise<number> {
    const startedAt = Date.now();
    const waitEndsAt = startedAt + Math.max(0, maxWaitMs);
    let deadline = this.liveDeadline(key);
    while (deadline != null && Date.now() < waitEndsAt) {
      await sleep(Math.min(deadline, waitEndsAt) - Date.now());
      const next = this.liveDeadline(key);
      if (next === deadline) {
        this.deadlines.delete(key);
        break;
      }
      deadline = next;
    }
    return Date.now() - startedAt;
  }

  private dropExpired(now: number): void {
    for (const [key, deadline] of this.deadlines) {
      if (deadline <= now) {
        this.deadlines.delete(key);
      }
    }
  }

  private holdFor(key: string, ms: number, logTag: string): void {
    if (!Number.isFinite(ms) || ms <= 0) {
      return;
    }
    const now = Date.now();
    this.dropExpired(now);
    const holdMs = Math.min(ms, MAX_HOLD_MS);
    const deadline = now + holdMs;
    if (deadline <= (this.deadlines.get(key) ?? 0)) {
      return;
    }
    this.deadlines.set(key, deadline);
    console.info(
      `${logTag} holding calls on this Notion connection for ${holdMs}ms`
    );
    for (const listener of this.listeners) {
      listener({ key, deadline });
    }
  }
}

export const notionTokenCooldowns = new NotionTokenCooldowns();
