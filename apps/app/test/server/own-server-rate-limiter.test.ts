import { describe, expect, it } from "vite-plus/test";

import { memoryRateLimiter } from "../../hosting/own-server/rate-limiter.ts";
import { LIMIT, rateLimiterContract } from "../contracts/rate-limiter.ts";

const RULE = { limit: 1, period: 60 };

describe("the rate limiter of the own server", () => {
  rateLimiterContract(() => Promise.resolve(memoryRateLimiter({ limit: LIMIT, period: 60 })));

  it("lets a key call again when its time is over", async () => {
    let now = 0;
    const { limit } = memoryRateLimiter(RULE, { now: () => now });

    const callAt = async (time: number) => {
      now = time;

      return (await limit({ key: "a" })).success;
    };

    expect([await callAt(0), await callAt(59_999), await callAt(60_000)]).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("forgets the oldest key when it is full, so a new visitor always gets in", async () => {
    const { limit } = memoryRateLimiter(RULE, { maxKeys: 2 });

    await limit({ key: "a" });
    await limit({ key: "b" });

    expect((await limit({ key: "c" })).success).toBe(true);
    expect((await limit({ key: "b" })).success).toBe(false);
    expect((await limit({ key: "a" })).success).toBe(true);
  });
});
