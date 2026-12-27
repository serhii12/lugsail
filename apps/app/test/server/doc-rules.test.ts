import { expect, it } from "vite-plus/test";

import { docProblems } from "../../scripts/doc-rules.ts";

const PROGRAMS = new Set(["playwright"]);

const problemsIn = (text: string, doc = "docs/guide.md") =>
  docProblems(
    new Map([
      ["package.json", '{ "name": "acme", "scripts": { "dev": "x" } }'],
      ["vite.config.ts", 'run: { tasks: {\n "check:docs": "node x" } }'],
      ["apps/app/package.json", '{ "name": "@acme/app", "scripts": { "e2e": "x" } }'],
      ["apps/app/src/jobs.ts", "export const startJob = () => read_order;"],
      ["README.md", ""],
      [doc, text],
    ]),
    PROGRAMS,
  ).map((problem) => problem.replace(`${doc}: `, ""));

it.each([
  ["a path", "Read `docs/gone.md`.", "docs/gone.md"],
  ["a path in a command", "Run `node apps/app/gone.ts --all`.", "apps/app/gone.ts"],
  ["a path in a block", "```sh\nnode acme/apps/gone.ts x\n```", "acme/apps/gone.ts"],
  ["a link that starts at the root", "[Start](README.md)", "README.md"],
  ["a task", "Run `vp run gone`.", "vp run gone"],
  ["a task of a package", "```sh\nvp run @acme/app#dev\n```", "vp run @acme/app#dev"],
  ["a program", "Run `vp exec gone install`.", "vp exec gone"],
  ["a command of vp", "Run `vp gone`.", "vp gone"],
  ["a function", "Call `startGone`.", "startGone"],
  ["an action", "Call `read_gone`.", "read_gone"],
])("finds %s that does not exist", (_what, text, problem) => {
  expect(problemsIn(text)).toEqual([problem]);
});

it("accepts what exists, and what the reader fills in", () => {
  const text = `Read \`src/jobs.ts\` and [Start](../README.md), then call \`startJob\` or \`read_order\`.

Turn on [\`their_name\`](https://pay.example/docs). Make \`packages/<name>/\`, and open \`/r?id=<id>\`.

\`\`\`sh
node acme/apps/app/src/jobs.ts
vp run check:docs && vp run -r dev && vp run @acme/app#e2e
pnpm exec vp exec playwright install
\`\`\``;

  expect(problemsIn(text)).toEqual([]);
});

it("accepts a planned name only in the block that has the mark", () => {
  const planned = "- Set `soonThere`.\n  Lands with payments part 2.";

  expect(problemsIn(planned)).toEqual([]);
  expect(problemsIn(`${planned}\n- Set \`neverThere\`.`)).toEqual(["neverThere"]);
});

it("reads llms.txt too", () => {
  expect(problemsIn("[Rules](GONE.md)", "llms.txt")).toEqual(["GONE.md"]);
});

const OPERATIONS = [
  "## Rotate a secret",
  "## A secret leaked",
  "## A person asks what you hold on them",
  "## I paid and got nothing",
  "## Restore drill record",
];

const guide = (parts: ReadonlyArray<string>) =>
  problemsIn(parts.join("\n\n"), "docs/operations.md");

it.each(OPERATIONS)("finds that the operations guide lost the part %s", (part) => {
  expect(guide(OPERATIONS)).toEqual([]);
  expect(guide(OPERATIONS.filter((each) => each !== part))).toEqual([part]);
});
