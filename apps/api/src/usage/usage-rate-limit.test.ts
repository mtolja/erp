import { describe, expect, it } from 'vitest';
import { UsageRateLimit } from './usage-rate-limit.js';

describe('UsageRateLimit', () => {
  it('allows the limit per minute per client, then answers 429 until the window ends', () => {
    let now = 0;
    const limit = new UsageRateLimit(2, () => now);
    limit.take('a');
    limit.take('a');
    limit.take('b');
    expect(() => limit.take('a')).toThrow(/retry in 60 s/);
    now = 60_000;
    expect(() => limit.take('a')).not.toThrow();
  });
});
