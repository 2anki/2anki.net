interface FailureBucket {
  count: number;
  resetAt: number;
}

export interface FailureCounterOptions {
  windowMs: number;
  maxFailures: number;
  maxKeys?: number;
  now?: () => number;
}

const DEFAULT_MAX_KEYS = 100_000;

// Counts only what the caller records as a failure, so a key can be cleared
// on success; InMemoryRateLimiter counts every check and cannot be cleared.
export class FailureCounter {
  private readonly buckets = new Map<string, FailureBucket>();
  private nextSweepAt: number;
  private readonly windowMs: number;
  private readonly maxFailures: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(options: FailureCounterOptions) {
    this.windowMs = options.windowMs;
    this.maxFailures = options.maxFailures;
    this.maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
    this.now = options.now ?? (() => Date.now());
    this.nextSweepAt = this.now() + this.windowMs;
  }

  trackedKeys(): number {
    return this.buckets.size;
  }

  private sweepExpired(now: number): void {
    if (now < this.nextSweepAt) {
      return;
    }
    this.dropExpired(now);
  }

  private dropExpired(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now >= bucket.resetAt) {
        this.buckets.delete(key);
      }
    }
    this.nextSweepAt = now + this.windowMs;
  }

  private makeRoom(now: number): void {
    if (this.buckets.size < this.maxKeys) {
      return;
    }
    this.dropExpired(now);
    const oldestKey = this.buckets.keys().next();
    if (this.buckets.size >= this.maxKeys && oldestKey.done !== true) {
      this.buckets.delete(oldestKey.value);
    }
  }

  private liveBucket(key: string, now: number): FailureBucket | null {
    const bucket = this.buckets.get(key);
    if (bucket == null || now >= bucket.resetAt) {
      return null;
    }
    return bucket;
  }

  msUntilAllowed(key: string): number {
    const now = this.now();
    const bucket = this.liveBucket(key, now);
    if (bucket == null || bucket.count < this.maxFailures) {
      return 0;
    }
    return bucket.resetAt - now;
  }

  recordFailure(key: string): void {
    const now = this.now();
    this.sweepExpired(now);
    const bucket = this.liveBucket(key, now);
    if (bucket == null) {
      this.buckets.delete(key);
      this.makeRoom(now);
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return;
    }
    bucket.count += 1;
  }

  forgiveOne(key: string): void {
    const bucket = this.liveBucket(key, this.now());
    if (bucket == null) {
      return;
    }
    bucket.count -= 1;
    if (bucket.count <= 0) {
      this.buckets.delete(key);
    }
  }

  clear(key: string): void {
    this.buckets.delete(key);
  }
}
