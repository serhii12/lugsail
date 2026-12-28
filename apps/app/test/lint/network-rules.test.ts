import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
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

// As JSON, so that each finding is one line with its message and its help. The format for people differs
// from one machine to the next, and one of them leaves the help out.
const lint = (...files: ReadonlyArray<string>) =>
  spawnSync("pnpm", ["exec", "vp", "lint", "--format=json", ...files], {
    cwd: REPO,
    encoding: "utf8",
  });

const PLACES = ["src/client/routes", "src/site"];

describe("the lint of the client and the site", () => {
  it.each(PLACES)("refuses every raw network call in %s", (place) => {
    const files = PLANTED.map(([name, source], index) => {
      // The dash in front keeps the file out of the route tree, and the copy of the app leaves it out, so
      // a test that builds or copies the app at the same moment does not see it.
      const file = join(REPO, "apps/app", place, `-planted-network-${process.pid}-${index}.ts`);

      writeFileSync(file, `${source}\n`);

      return { name, file };
    });

    try {
      const { status, stdout } = lint(...files.map(({ file }) => file));
      const refused = stdout.split("\n").filter((line) => line.includes("typed client"));

      const missed = files.filter(
        ({ file }) => !refused.some((line) => line.includes(basename(file))),
      );

      expect(status).not.toBe(0);
      expect(refused).toHaveLength(PLANTED.length);
      expect(missed.map(({ name }) => name)).toEqual([]);
    } finally {
      for (const { file } of files) {
        rmSync(file);
      }
    }
  });

  it("allows the raw calls in api.ts, which is the one way out", () => {
    const result = lint(join(REPO, "apps/app/src/client/api.ts"));

    expect(result.status).toBe(0);
  });
});
