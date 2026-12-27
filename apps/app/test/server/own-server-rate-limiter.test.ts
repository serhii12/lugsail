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

  it("counts a key as new when its time starts again, so an older one goes first", async () => {
    let now = 0;
    const { limit } = memoryRateLimiter(RULE, { now: () => now, maxKeys: 3 });

    await limit({ key: "a" });
    now = 30_000;
    await limit({ key: "b" });
    now = 60_000;
    // Starts the second time of `a`. Now `b` is the oldest, and goes when a fourth key comes.
    await limit({ key: "a" });
    await limit({ key: "c" });
    await limit({ key: "d" });

    expect((await limit({ key: "a" })).success).toBe(false);
  });

  it("remembers 100,000 callers when nobody says how many", async () => {
    const { limit } = memoryRateLimiter(RULE);
    const callers = Array.from({ length: 100_000 }, (_, caller) => limit({ key: String(caller) }));

    await Promise.all(callers);
    expect((await limit({ key: "0" })).success).toBe(false);

    await limit({ key: "one more" });
    expect((await limit({ key: "0" })).success).toBe(true);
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
