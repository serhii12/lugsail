import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type Host, readAnswers, readFlags } from "../../../../scripts/init/answers.ts";
import { editMixed } from "../../../../scripts/init/databases.ts";
import { withoutUnits } from "../../../../scripts/init/markdown.ts";
import { nextSteps } from "../../../../scripts/init/next-steps.ts";
import { withoutEntries, withoutJob } from "../../../../scripts/init/yaml.ts";

const isOld = (text: string): boolean => text.includes("OLD");
const isOnlyOld = (text: string): boolean => isOld(text) && !text.includes("NEW");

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

  it("leave out what a flag answered", async () => {
    const { ask, asked } = person("d1");

    await readAnswers(readFlags(["acme"]), ask);

    expect(asked).toEqual([expect.stringContaining("Database")]);
  });

  it("ask again after a bad answer", async () => {
    const { ask, asked } = person("Acme Notes", "acme-notes", "d1");

    expect(await readAnswers(readFlags([]), ask)).toMatchObject({ name: "acme-notes" });
    expect(asked).toHaveLength(3);
  });

  it("do not start when a flag is wrong", async () => {
    const { ask, asked } = person("acme");

    await expect(readAnswers(readFlags(["--db", "mysql"]), ask)).rejects.toThrow("mysql");
    expect(asked).toEqual([]);
  });
});

describe("the next steps", () => {
  const answers = { name: "acme", database: "postgres", host: "supabase" } as const;

  it("say what to install, and still fit on six lines", () => {
    const steps = nextSteps(answers, { mise: false, docker: false, git: false });

    expect(steps.length).toBeLessThanOrEqual(6);
    expect(steps.join("\n")).toMatch(/install mise[\s\S]*Install Docker[\s\S]*git init/u);
    expect(steps.join("\n")).not.toMatch(/(?<!pnpm exec )\bvp run/u);
  });

  it("need no Docker for D1", () => {
    const steps = nextSteps(
      { name: "acme", database: "d1", host: "later" },
      { mise: true, docker: false, git: true },
    );

    expect(steps.join("\n")).not.toMatch(/docker/iu);
  });

  it.each<[Host, string]>([
    ["planetscale", "PlanetScale"],
    ["supabase", "Supabase"],
    ["neon", "Neon"],
  ])("name the host %s", (host, name) => {
    const steps = nextSteps({ ...answers, host }, { mise: true, docker: true, git: true });

    expect(steps.at(-1)).toContain(name);
  });
});

describe("a document", () => {
  it.each([
    ["a paragraph", "One.\n\nThe OLD\nway.\n\nTwo.\n", "One.\n\nTwo.\n"],
    [
      "a section and what is below it",
      "# A\n\nOne.\n\n## OLD\n\nx\n\n### y\n\nz\n\n## B\n\nTwo.\n",
      "# A\n\nOne.\n\n## B\n\nTwo.\n",
    ],
    ["a heading that has nothing left", "# A\n\nOne.\n\n## B\n\nOLD.\n", "# A\n\nOne.\n"],
    ["a table row", "| a |\n| - |\n| OLD |\n| b |\n", "| a |\n| - |\n| b |\n"],
    ["a code block", "One.\n\n```\nOLD\n\n# x\n```\n", "One.\n"],
    ["a numbered item, and counts again", "1. a\n2. OLD\n   more\n3. c\n", "1. a\n2. c\n"],
  ])("loses %s", (_case, text, expected) => {
    expect(withoutUnits(text, isOld)).toBe(expected);
  });

  it("keeps the rest as it was written", () => {
    const text = "# A\n\n1. a\n1. b\n\n```sh\n# not a heading\n\nrun\n```\n\n## Empty\n";

    expect(withoutUnits(text, isOld)).toBe(text);
  });
});

const WORKFLOW = `# About the jobs.
#
# OLD needs a server.
jobs:
  check:
    steps:
      - run: install

      # Starts it.
      - name: Start OLD
        run: up

      - name: Migrate
        run: migrate
        env:
          # NEW reads one, OLD the other.
          OLD_URL: x
          NEW_ID: y

      - name: Report
        run: report
        env:
          OLD_URL: x

  # Tries a copy.
  template:
    steps:
      - run: try

  done:
    needs: [check, template]
    steps:
      - run: finish
`;

describe("a workflow", () => {
  it("loses the steps, values and comments of the old part, and keeps shared steps", () => {
    expect(withoutEntries(WORKFLOW, isOld)).toBe(`# About the jobs.
#
jobs:
  check:
    steps:
      - run: install

      - name: Migrate
        run: migrate
        env:
          NEW_ID: y

      - name: Report
        run: report

  # Tries a copy.
  template:
    steps:
      - run: try

  done:
    needs: [check, template]
    steps:
      - run: finish
`);
  });

  it("loses a whole step when only its command names the old part", () => {
    const step = "steps:\n  - name: Boot\n    run: OLD up\n  - run: check\n";

    expect(withoutEntries(step, isOld)).toBe("steps:\n  - run: check\n");
  });

  it("never leaves a step without its command", () => {
    const step = "steps:\n  - name: Boot NEW\n    run: OLD up\n";
    expect(withoutEntries(step, isOnlyOld)).toBe(step);
  });

  it("loses a job, and no other job waits for it", () => {
    const text = withoutJob(WORKFLOW, "template");

    expect(text).not.toMatch(/template|Tries a copy|run: try/u);
    expect(text).toContain("  done:\n    needs: [check]\n");
  });
});

it("fails when code that serves both databases changed its shape", () => {
  expect(() => editMixed("vite.config.ts", "export default {};", "postgres")).toThrow(
    "vite.config.ts changed",
  );
});
