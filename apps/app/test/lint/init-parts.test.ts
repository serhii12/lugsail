import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { readAnswers, readFlags } from "../../../../scripts/init/answers.ts";
import { withoutPackages } from "../../../../scripts/init/lockfile.ts";
import { keepParts } from "../../../../scripts/init/markers.ts";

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
      ["acme-notes", "cloudflare", "postgres", "neon", "/tmp/x"],
      ["acme-notes", "--db", "postgres", "--host", "neon", "--to", "/tmp/x"],
    ],
    [
      ["acme-notes", "", "", "", ""],
      ["acme-notes", "--db", "postgres"],
    ],
    [
      ["acme-notes", "", "D1", ""],
      ["acme-notes", "--db", "d1"],
    ],
    // Your own server runs Postgres, so nothing asks for a database.
    [
      ["acme-notes", "own-server", ""],
      ["acme-notes", "--on", "own-server"],
    ],
    [
      ["acme-notes", "own-server", ""],
      ["acme-notes", "--on", "own-server", "--db", "postgres"],
    ],
  ])("give the same answers as flags: %j", async (lines, args) => {
    const { ask, asked } = person(...lines);

    expect(await readAnswers(readFlags([]), ask)).toEqual(
      await readAnswers(readFlags(args), undefined),
    );
    expect(asked).toHaveLength(lines.length);
  });

  it("leave out what a flag answered, and come again after a bad answer", async () => {
    const { ask, asked } = person("", "mysql", "d1", "");

    expect(await readAnswers(readFlags(["acme"]), ask)).toMatchObject({ database: "d1" });
    expect(asked).toEqual([
      expect.stringContaining("Where it runs"),
      expect.stringContaining("Database"),
      expect.stringContaining("Database"),
      expect.stringContaining("../acme"),
    ]);
  });
});

describe("the markers", () => {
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
    ["a.yml", "a: 1\n# only: cloudflare, d1\nb: 2\n# end\nc: 3\n", "a: 1\nb: 2\nc: 3\n"],
    ["a.yml", "a: 1\n# only: cloudflare, postgres\nb: 2\n# end\nc: 3\n", "a: 1\nc: 3\n"],
    ["a.yml", "a: 1\n# only: own-server\nb: 2\n# end\nc: 3\n", "a: 1\nc: 3\n"],
    ["a.ts", "\n\n\na();\n\n\n", "\n\n\na();\n\n\n"],
    ["a.yml", "# only: d1\nrun: |\n  a\n\n\n  b\n# end\n", "run: |\n  a\n\n\n  b\n"],
  ])("keep one part of %s: %j", (path, text, expected) => {
    expect(keepParts(path, text, ["d1", "cloudflare"])).toBe(expected);
  });

  it.each([
    ["not closed", "a.yml", "# only: d1\na: 1\n"],
    ["not opened", "a.yml", "a: 1\n# end\n"],
    ["nested", "a.yml", "# only: d1\n# only: postgres\na: 1\n# end\n# end\n"],
    ["for an unknown part", "a.yml", "# only: mysql\na: 1\n# end\n"],
    ["in an unknown kind of file", "a.sh", "# only: d1\na\n# end\n"],
    ["in JSON", "a.json", "// only: d1\n{}\n// end\n"],
    ["in the form of another file", "a.md", "# only: d1\n\na\n\n# end\n"],
    ["on a last line with no line break", "a.yml", "# only: d1\na: 1\n# end"],
    ["on lines that end with CRLF", "a.yml", "# only: d1\r\na: 1\r\n# end\r\n"],
    ["written with no space", "a.yml", "# only:postgres\na: 1\n# end\n"],
    ["written tight in HTML", "a.md", "<!--only: d1-->\n\na\n\n<!--end-->\n"],
    ["written with a capital", "a.yml", "# Only: d1\na: 1\n"],
    ["behind code", "a.ts", "a(); // only: d1\nb();\n// end\n"],
  ])("stop the script when one is %s", (_case, path, text) => {
    expect(() => keepParts(path, text, ["d1", "cloudflare"])).toThrow(
      `${path} has a broken marker`,
    );
  });

  it("take no line that is more than a comment", () => {
    const text = 'const a = "# end";\n// only: d1\nconst b = "// end";\n// end\n';

    expect(keepParts("a.ts", text, ["d1"])).toBe('const a = "# end";\nconst b = "// end";\n');
    expect(() => keepParts("a.ts", 'const a = "// only: d1";\n', ["d1"])).toThrow("broken marker");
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
