// Small in-memory fixed-window limiter for expensive endpoints (TVBox search fans out to third-party sites).
// Per process: good enough to stop one account from hammering upstream sites; not a distributed limiter.
export class RateLimiter {
  private hits = new Map<string, { start: number; count: number }>();
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  /** Returns true when the call is allowed, and counts it. */
  take(key: string, now = Date.now()): boolean {
    const hit = this.hits.get(key);
    if (!hit || now - hit.start >= this.windowMs) {
      if (this.hits.size > 5_000) this.prune(now);
      this.hits.set(key, { start: now, count: 1 });
      return true;
    }
    if (hit.count >= this.limit) return false;
    hit.count++;
    return true;
  }

  private prune(now: number) {
    for (const [k, v] of this.hits) if (now - v.start >= this.windowMs) this.hits.delete(k);
  }
}
