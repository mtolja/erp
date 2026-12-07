import { AppError } from '../common/errors.js';

/**
 * A small fixed-window rate limit per API client, kept in memory (spec §4.3 "rate limits").
 * Enough for one API process; behind several processes each one counts on its own, which only
 * makes the effective limit higher, never blocks a caller wrongly.
 */
export class UsageRateLimit {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    readonly perMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts one request; throws 429 with the seconds to wait when the client is over its limit. */
  take(clientId: string): void {
    const t = this.now();
    const w = this.windows.get(clientId);
    if (!w || t - w.start >= 60_000) {
      this.windows.set(clientId, { start: t, count: 1 });
      return;
    }
    w.count += 1;
    if (w.count > this.perMinute) {
      const retryAfter = Math.ceil((w.start + 60_000 - t) / 1000);
      throw new AppError('rate_limited', `More than ${this.perMinute} requests a minute; retry in ${retryAfter} s`, 429, { retryAfterSeconds: retryAfter });
    }
  }
}
