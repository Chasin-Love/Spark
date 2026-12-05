// Per-provider requests-per-minute pacing. It never rejects: a request that would go over the
// provider's own per-minute limit is held until a slot is free (at most maxWaitMs), so the
// provider does not answer 429 and the user's request still goes through.

/** Defaults only where a free provider publishes a per-minute limit. nvidia: build.nvidia.com FAQ says "up to 40 requests per minute" (https://build.nvidia.com/search), model-dependent, so it is a ceiling to pace under. Override with "requestsPerMinute" in providers.json. */
export const DEFAULT_RPM: Readonly<Record<string, number>> = { nvidia: 40 };

export class RateLimiter {
  private readonly stamps = new Map<string, number[]>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly maxWaitMs = 60_000,
  ) {}

  /** Reserve a slot. Resolves with how long the request was held (ms). 0 or undefined rpm means no pacing. */
  async acquire(provider: string, rpm: number | undefined): Promise<number> {
    if (!rpm || rpm <= 0) return 0;
    let waited = 0;
    for (;;) {
      const t = this.now();
      const list = (this.stamps.get(provider) ?? []).filter((s) => t - s < 60_000);
      if (list.length < rpm) {
        list.push(t);
        this.stamps.set(provider, list);
        return waited;
      }
      const wait = Math.max(1, 60_000 - (t - list[0]!));
      if (waited + wait > this.maxWaitMs) {
        // Never block: after the longest wait we allow, send it and let the provider decide.
        list.push(t);
        this.stamps.set(provider, list);
        return waited;
      }
      this.stamps.set(provider, list);
      await this.sleep(wait);
      waited += wait;
    }
  }
}
