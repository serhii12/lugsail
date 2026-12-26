import { expect, it } from "vite-plus/test";

import type { RateLimiter } from "../../hosting/host.ts";

// `limiter` lets a key call this many times.
export const LIMIT = 3;

export const rateLimiterContract = (limiter: () => Promise<RateLimiter>) =>
  it("refuses a key after its last call, and no other key", async () => {
    const { limit } = await limiter();
    const [key, other] = [crypto.randomUUID(), crypto.randomUUID()];
    const calls = Array.from({ length: LIMIT + 1 }, () => limit({ key }));
    const answers = await Promise.all(calls);

    expect(answers.filter(({ success }) => success)).toHaveLength(LIMIT);
    expect((await limit({ key: other })).success).toBe(true);
  });
