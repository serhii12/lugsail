import { afterEach, beforeEach, vi } from "vite-plus/test";

const MINUTE = 60_000;
const MONTH = 30 * 24 * 60 * MINUTE;

// Half past an hour, so that a test of some minutes stays in it.
let next = Date.UTC(2019, 0, 20, 10, 30);

// Only the clock stands still. The databases need their timers.
const setClock = (now: number) => vi.useFakeTimers({ toFake: ["Date"], now });

// Tests share a database. Each one gets a time a month before the last one, so a run has only the
// work of its own test.
export const ownTimes = () => {
  let start = next;

  beforeEach(() => {
    next -= MONTH;
    start = next;
    setClock(start);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  return { goTo: (minutes: number) => setClock(start + minutes * MINUTE) };
};
