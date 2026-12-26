import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

const APP_DIR = join(import.meta.dirname, "..");

// Text that only one adapter's stores or driver have.
const MARKERS = {
  d1: ["d1.sessions.find", "d1.idempotency_keys.claim", ".prepare("],
  postgres: ["postgres.sessions.find", "postgres.idempotency_keys.claim", "@effect/sql-pg"],
};

test("the Worker carries one database adapter and nothing of the other", () => {
  const { imports } = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8"));
  const picked = imports["#database/*"].includes("/postgres/") ? "postgres" : "d1";

  const bundle = globSync(join(APP_DIR, ".cloudflare/output/v1/workers/default/bundle/**/*.js"))
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");

  const found = (marker: string) => bundle.includes(marker);

  expect(MARKERS[picked].filter((marker) => !found(marker))).toEqual([]);
  expect(MARKERS[picked === "d1" ? "postgres" : "d1"].filter(found)).toEqual([]);
  // The dev passwords are in the scripts and the local binding, never in Worker code.
  expect(found("dev-only")).toBe(false);
});
