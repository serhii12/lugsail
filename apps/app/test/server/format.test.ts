import { afterEach, expect, it, vi } from "vite-plus/test";

import { formatFor } from "../../src/language/format.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("never writes a date in the time zone of the machine, and survives one that does not exist", () => {
  vi.stubEnv("TZ", "Asia/Tokyo");

  const late = new Date("2026-12-31T20:00:00Z");

  const day = (timeZone: string | undefined) =>
    formatFor("en").date(late, { day: "numeric", timeZone });

  expect([undefined, "Mars/Olympus", "Asia/Tokyo"].map(day)).toEqual(["31", "31", "1"]);
});
