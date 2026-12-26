import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type Host, readAnswers, readFlags } from "../../../../scripts/init/answers.ts";
import { withoutPackages } from "../../../../scripts/init/lockfile.ts";
import { keepParts } from "../../../../scripts/init/markers.ts";
import { nextSteps } from "../../../../scripts/init/next-steps.ts";

// Types these lines one after the other, and records what was asked.
const person = (...lines: string[]) => {
  const asked: string[] = [];

  const ask = (question: string) => {
    asked.push(question);

    return Promise.resolve(lines.shift() ?? "");
  };

  return { ask, asked };
};

describe("the questions", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    [
      ["acme-notes", "postgres", "neon"],
      ["acme-notes", "--db", "postgres", "--host", "neon"],
    ],
    [
      ["acme-notes", "", ""],
      ["acme-notes", "--db", "postgres"],
    ],
    [
      ["acme-notes", "D1"],
      ["acme-notes", "--db", "d1"],
    ],
  ])("give the same answers as flags: %j", async (lines, args) => {
    const { ask, asked } = person(...lines);

    expect(await readAnswers(readFlags([]), ask)).toEqual(
      await readAnswers(readFlags(args), undefined),
    );
    expect(asked).toHaveLength(lines.length);
  });

  it("leave out what a flag answered, and come again after a bad answer", async () => {
    const { ask, asked } = person("mysql", "d1");

    expect(await readAnswers(readFlags(["acme"]), ask)).toMatchObject({ database: "d1" });
    expect(asked).toEqual([
      expect.stringContaining("Database"),
      expect.stringContaining("Database"),
    ]);
  });
});

describe("the next steps", () => {
  const answers = { name: "acme", database: "postgres", host: "supabase" } as const;

  it("say what to install, and still fit on six lines", () => {
    const steps = nextSteps(answers, "/", () => false);

    expect(steps.length).toBeLessThanOrEqual(6);
    expect(steps.join("\n")).toMatch(/install mise[\s\S]*Install Docker[\s\S]*git init/u);
    expect(steps.join("\n")).not.toMatch(/(?<!pnpm exec )\bvp run/u);
  });

  it("need no Docker for D1", () => {
    const steps = nextSteps({ ...answers, database: "d1" }, "/", () => false);

    expect(steps.join("\n")).not.toMatch(/docker/iu);
  });

  it.each<[Host, string]>([
    ["planetscale", "PlanetScale"],
    ["supabase", "Supabase"],
    ["neon", "Neon"],
  ])("name the host %s", (host, name) => {
    expect(nextSteps({ ...answers, host }, "/", () => true).at(-1)).toContain(name);
  });
});

describe("the markers", () => {
  const PARTS = { postgres: false, d1: true };

  it.each([
    [
      "a.md",
      "One.\n\n<!-- only: postgres -->\n\nTwo.\n\n```sh\npg_dump\n```\n\n<!-- end -->\n\n<!-- only: d1 -->\n\nThree.\n\n<!-- end -->\n\nFour.\n",
      "One.\n\nThree.\n\nFour.\n",
    ],
    [
      "a.yml",
      "steps:\n  - run: a\n\n  # only: postgres\n  - run: b\n    env:\n      C: d\n  # end\n\n  - run: e\n",
      "steps:\n  - run: a\n\n  - run: e\n",
    ],
    [
      "a.ts",
      "a(\n  // only: d1\n  b,\n  // end\n  // only: postgres\n  c,\n  // end\n);\n",
      "a(\n  b,\n);\n",
    ],
    ["a.sql", "-- only: postgres\nSELECT 1;\n-- end\n", ""],
    ["a.md", "One.\n\n<!-- only: postgres -->\n\nTwo.\n\n<!-- end -->\n", "One.\n"],
    ["a.md", "# only: postgres\n\n\n# end\n", "# only: postgres\n\n\n# end\n"],
  ])("keep one part of %s: %j", (path, text, expected) => {
    expect(keepParts(path, text, PARTS)).toBe(expected);
  });

  it.each([
    ["not closed", "# only: d1\na: 1\n", "no partner"],
    ["not opened", "a: 1\n# end\n", "no partner"],
    ["nested", "# only: d1\n# only: postgres\na: 1\n# end\n# end\n", "inside another block"],
    ["unknown", "# only: mysql\na: 1\n# end\n", "not one of postgres, d1"],
    ["named like a built-in", "# only: toString\na: 1\n# end\n", "not one of"],
  ])("stop the script when one is %s", (_case, text, message) => {
    expect(() => keepParts("a.yml", text, PARTS)).toThrow(message);
  });
});

const LOCKFILE = `---
lockfileVersion: '9.0'
---
catalogs:
  default:
    '@x/driver':
      specifier: 1.0.0
      version: 1.0.0
    app:
      specifier: 1.0.0
      version: 1.0.0

importers:

  apps/app:
    dependencies:
      '@x/driver':
        specifier: 'catalog:'
        version: 1.0.0(app@1.0.0)
      app:
        specifier: 'catalog:'
        version: 1.0.0

packages:

  '@x/driver@1.0.0':
    resolution: {integrity: sha512-a}
    peerDependencies:
      app: 1.0.0

  app@1.0.0:
    resolution: {integrity: sha512-b}

  only-driver@2.0.0:
    resolution: {integrity: sha512-c}

  shared@3.0.0:
    resolution: {integrity: sha512-d}

snapshots:

  '@x/driver@1.0.0(app@1.0.0)':
    dependencies:
      app: 1.0.0
      only-driver: 2.0.0

  app@1.0.0:
    dependencies:
      shared: 3.0.0

  only-driver@2.0.0:
    dependencies:
      shared: 3.0.0

  shared@3.0.0: {}
`;

it("takes a package and what only it needs out of the lockfile", () => {
  const without = withoutPackages(LOCKFILE, ["@x/driver"]);

  expect(without).not.toMatch(/driver/u);
  expect(without.match(/^ {2}\S+@.*:/gmu)).toEqual([
    "  app@1.0.0:",
    "  shared@3.0.0:",
    "  app@1.0.0:",
    "  shared@3.0.0:",
  ]);
  expect(without).toContain("    app:\n      specifier: 1.0.0\n      version: 1.0.0\n\nimporters:");
  expect(withoutPackages(LOCKFILE, ["app"])).toContain("  app@1.0.0:\n    dependencies:");
});
