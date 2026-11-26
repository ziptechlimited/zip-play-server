/** Fixed-window limiter keyed by e.g. IP or IP+email. */
export class RateLimiter {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(private max: number, private windowMs: number, private now: () => number = Date.now) {}

  allow(key: string): boolean {
    const t = this.now();
    const h = this.hits.get(key);
    if (!h || h.until <= t) {
      this.hits.set(key, { n: 1, until: t + this.windowMs });
      if (this.hits.size > 10_000) this.prune(t);
      return true;
    }
    h.n += 1;
    return h.n <= this.max;
  }

  private prune(t: number) {
    for (const [k, h] of this.hits) if (h.until <= t) this.hits.delete(k);
  }
}
