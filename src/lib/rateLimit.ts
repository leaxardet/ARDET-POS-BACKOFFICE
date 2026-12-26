export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

export class LoginRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(maxAttempts = 5, windowMs = 5 * 60 * 1000, maxBuckets = 5000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.maxBuckets = maxBuckets;
  }

  check(key: string, nowMs = Date.now()): RateLimitDecision {
    const recent = this.prune(key, nowMs);
    if (recent.length >= this.maxAttempts) {
      const oldest = recent[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterSeconds };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailure(key: string, nowMs = Date.now()): void {
    if (this.buckets.size >= 500) {
      this.sweepExpired(nowMs);
    }
    if (!this.buckets.has(key) && this.buckets.size >= this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) {
        this.buckets.delete(oldestKey);
      }
    }
    const recent = this.prune(key, nowMs);
    recent.push(nowMs);
    this.buckets.set(key, recent);
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  private sweepExpired(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    for (const [k, entries] of this.buckets.entries()) {
      const recent = entries.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        this.buckets.delete(k);
      } else if (recent.length !== entries.length) {
        this.buckets.set(k, recent);
      }
    }
  }

  private prune(key: string, nowMs: number): number[] {
    const entries = this.buckets.get(key) ?? [];
    const cutoff = nowMs - this.windowMs;
    const recent = entries.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.buckets.delete(key);
    } else {
      this.buckets.set(key, recent);
    }
    return recent;
  }
}
