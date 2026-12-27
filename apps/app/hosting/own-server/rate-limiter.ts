import type { RateLimiter } from "../host.ts";

interface Rule {
  readonly limit: number;
  // In seconds.
  readonly period: number;
}

interface Options {
  readonly now?: () => number;
  // About 13 MB of memory at this size.
  readonly maxKeys?: number;
}

// Counts in this process only, so a restart forgets every count.
export const memoryRateLimiter = (
  { limit, period }: Rule,
  { now = Date.now, maxKeys = 100_000 }: Options = {},
): RateLimiter => {
  // In the order in which the time of each key started.
  const windows = new Map<string, { calls: number; readonly endsAt: number }>();

  const start = (key: string) => {
    windows.delete(key);

    const [oldest] = windows.keys();

    // The oldest goes, and the new one is not refused, so a flood of keys locks nobody out.
    if (windows.size >= maxKeys && oldest !== undefined) {
      windows.delete(oldest);
    }

    const window = { calls: 0, endsAt: now() + period * 1_000 };

    windows.set(key, window);

    return window;
  };

  return {
    limit: ({ key }) => {
      const known = windows.get(key);
      const window = known === undefined || known.endsAt <= now() ? start(key) : known;

      window.calls += 1;

      return Promise.resolve({ success: window.calls <= limit });
    },
  };
};
