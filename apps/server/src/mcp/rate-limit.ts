export interface McpRateLimitResult {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface McpRateLimiterOptions {
  readonly windowMs: number;
  readonly maxRequests: number;
  readonly maxWrites: number;
  readonly now?: () => Date;
}

const MAX_TRACKED_BUCKETS = 2000;

export class McpRateLimiter {
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly maxWrites: number;
  private readonly now: () => Date;
  private readonly requestBuckets = new Map<string, number[]>();
  private readonly writeBuckets = new Map<string, number[]>();

  constructor(options: McpRateLimiterOptions) {
    this.windowMs = options.windowMs;
    this.maxRequests = options.maxRequests;
    this.maxWrites = options.maxWrites;
    this.now = options.now ?? (() => new Date());
  }

  private peek(
    buckets: Map<string, number[]>,
    tokenId: string,
    limit: number,
    count = 1,
  ): McpRateLimitResult {
    const nowMs = this.now().getTime();
    const cutoff = nowMs - this.windowMs;
    const existing = buckets.get(tokenId);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length + count > limit) {
      const oldest = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - nowMs);
      return {
        allowed: false,
        limit,
        remaining: Math.max(0, limit - active.length),
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }

    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - active.length),
      retryAfterSeconds: 0,
    };
  }

  private consume(
    buckets: Map<string, number[]>,
    tokenId: string,
    limit: number,
    count = 1,
  ): McpRateLimitResult {
    const nowMs = this.now().getTime();
    const cutoff = nowMs - this.windowMs;
    const existing = buckets.get(tokenId);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length + count > limit) {
      buckets.set(tokenId, active);
      const oldest = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1, oldest + this.windowMs - nowMs);
      return {
        allowed: false,
        limit,
        remaining: Math.max(0, limit - active.length),
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
      };
    }

    for (let i = 0; i < count; i += 1) {
      active.push(nowMs);
    }
    buckets.set(tokenId, active);

    if (buckets.size > MAX_TRACKED_BUCKETS) {
      this.pruneStaleBuckets(buckets, cutoff);
    }

    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - active.length),
      retryAfterSeconds: 0,
    };
  }

  private pruneStaleBuckets(buckets: Map<string, number[]>, cutoff: number): void {
    for (const [key, timestamps] of buckets.entries()) {
      const remaining = timestamps.filter((ts) => ts > cutoff);
      if (remaining.length === 0) {
        buckets.delete(key);
      } else {
        buckets.set(key, remaining);
      }
    }
  }

  peekRequest(tokenId: string, count = 1): McpRateLimitResult {
    return this.peek(this.requestBuckets, tokenId, this.maxRequests, count);
  }

  consumeRequest(tokenId: string, count = 1): McpRateLimitResult {
    return this.consume(this.requestBuckets, tokenId, this.maxRequests, count);
  }

  consumeWrite(tokenId: string, count = 1): McpRateLimitResult {
    return this.consume(this.writeBuckets, tokenId, this.maxWrites, count);
  }

  reset(tokenId?: string): void {
    if (tokenId === undefined) {
      this.requestBuckets.clear();
      this.writeBuckets.clear();
      return;
    }
    this.requestBuckets.delete(tokenId);
    this.writeBuckets.delete(tokenId);
  }
}
