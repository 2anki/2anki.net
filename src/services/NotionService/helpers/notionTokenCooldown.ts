import { createHash } from 'node:crypto';

const MAX_HOLD_MS = 60_000;

export interface NotionRateLimitCooldown {
  waitUntilClear(): Promise<void>;
  holdFor(ms: number, logTag: string): void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function tokenKey(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const NO_COOLDOWN: NotionRateLimitCooldown = {
  waitUntilClear: async () => undefined,
  holdFor: () => undefined,
};

export class NotionTokenCooldowns {
  private readonly deadlines = new Map<string, number>();

  forToken(token: string | undefined): NotionRateLimitCooldown {
    if (token == null || token === '') {
      return NO_COOLDOWN;
    }
    const key = tokenKey(token);
    return {
      waitUntilClear: () => this.waitUntilClear(key),
      holdFor: (ms, logTag) => this.holdFor(key, ms, logTag),
    };
  }

  get size(): number {
    return this.deadlines.size;
  }

  clear(): void {
    this.deadlines.clear();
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

  private async waitUntilClear(key: string): Promise<void> {
    let deadline = this.liveDeadline(key);
    while (deadline != null) {
      await sleep(deadline - Date.now());
      const next = this.liveDeadline(key);
      if (next === deadline) {
        this.deadlines.delete(key);
        return;
      }
      deadline = next;
    }
  }

  private dropExpired(now: number): void {
    for (const [key, deadline] of this.deadlines) {
      if (deadline <= now) {
        this.deadlines.delete(key);
      }
    }
  }

  private holdFor(key: string, ms: number, logTag: string): void {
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
  }
}

export const notionTokenCooldowns = new NotionTokenCooldowns();
