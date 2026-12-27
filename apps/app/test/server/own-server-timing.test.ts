import { expect, it } from "vite-plus/test";
import { parse } from "yaml";

import { DRAIN_MS, GIVE_UP_MS, TIMEOUTS } from "../../hosting/own-server/timing.ts";
import { LONGEST_REQUEST_MS } from "../../src/server/app/deadline.ts";
import { kitFile } from "../support/own-server-files.ts";

it("waits longer for headers than for the next request, or Node could end a connection in use", () => {
  expect(TIMEOUTS.headersTimeout).toBeGreaterThan(TIMEOUTS.keepAliveTimeout);
});

it("stops after the longest request, and before Docker kills the process", () => {
  const { stop_timeout: seconds } = parse(kitFile("config/deploy.yml")).servers.web;

  expect(DRAIN_MS).toBeGreaterThanOrEqual(LONGEST_REQUEST_MS);
  // Time to close the pool and to send the last traces.
  expect(GIVE_UP_MS - DRAIN_MS).toBeGreaterThanOrEqual(5_000);
  expect(seconds * 1_000 - GIVE_UP_MS).toBeGreaterThanOrEqual(5_000);
});
