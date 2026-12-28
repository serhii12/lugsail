import type { Mode } from "./modes.ts";

// The most calls of one caller in a minute. A person is one caller, and each client that acts for them
// is another.
export const limitsFor = (mode: Mode) => {
  // The browser tests all come from one IP, and the counts stay when they run again.
  const perMinute = (limit: number) => ({
    limit: mode === "e2e" ? limit * 10 : limit,
    period: 60 as const,
  });

  return {
    API_LIMITER: perMinute(120),
    // Per IP, before any auth check: invalid tokens and random cookies count too.
    IP_LIMITER: perMinute(600),
    // Per IP on /auth/*: each login start writes a row.
    AUTH_LIMITER: perMinute(20),
  };
};
