import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vite-plus/test";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

// Each one is a raw network call in the client. The lint must refuse every one of them.
const PLANTED = [
  ["a bare fetch to the API", 'export const load = () => fetch("/api/v1/me");'],
  ["fetch on window", 'export const load = () => window.fetch("/api/v1/me");'],
  ["fetch on globalThis by name", 'export const load = () => globalThis["fetch"]("/api/v1/me");'],
  ["a beacon", 'export const report = () => navigator.sendBeacon("/api/events", "{}");'],
  ["a socket", 'export const open = () => new WebSocket("wss://example.test/socket");'],
] as const;

const lint = (file: string) =>
  spawnSync("pnpm", ["exec", "vp", "lint", file], { cwd: REPO, encoding: "utf8" });

describe("the lint of the client and the site", () => {
  it.each(PLANTED)("refuses %s in a route file", (_case, source) => {
    const file = join(REPO, "apps/app/src/client/routes", `planted-network-${process.pid}.ts`);

    writeFileSync(file, `${source}\n`);

    try {
      const result = lint(file);

      expect(result.status).not.toBe(0);
      expect(`${result.stdout}${result.stderr}`).toContain("typed client");
    } finally {
      rmSync(file);
    }
  });

  it("allows the raw calls in api.ts, which is the one way out", () => {
    const result = lint(join(REPO, "apps/app/src/client/api.ts"));

    expect(result.status).toBe(0);
  });
});
