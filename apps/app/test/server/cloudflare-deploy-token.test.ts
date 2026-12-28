import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import {
  CHECKED,
  DATABASES,
  DONE,
  MADE,
  NAME,
  REPO,
  startTokenRun,
  type TokenRun,
  ZONE,
} from "../support/cloudflare-token.ts";

// Each one starts a real program.
vi.setConfig({ testTimeout: 30_000 });

const [{ database, right } = { database: "", right: "" }] = DATABASES;

let run: TokenRun;

afterEach(async () => {
  await run.stop();
});

it.each(DATABASES)("makes the token for $database and hands it to GitHub", async (kind) => {
  run = await startTokenRun(kind.database);

  const { status, output, stdout, stderr } = await run.start();

  expect({ status, output }).toMatchObject({ status: 0 });
  expect(run.created).toEqual([
    {
      name: NAME,
      policies: [
        {
          effect: "allow",
          resources: { [`com.cloudflare.api.account.${run.account}`]: "*" },
          permission_groups: [{ id: "id-scripts" }, { id: kind.group }],
        },
        {
          effect: "allow",
          resources: { [`com.cloudflare.api.account.zone.${ZONE.id}`]: "*" },
          permission_groups: [{ id: "id-routes" }],
        },
      ],
    },
  ]);
  expect(run.log()).toEqual(DONE);
  expect(run.ghCalls().map(({ args, stdin }) => [args.join(" "), stdin])).toEqual([
    ["--version", ""],
    ["auth status --hostname github.com", ""],
    ["repo view --json nameWithOwner,isPrivate,url", ""],
    [`api repos/${REPO}/environments/production`, ""],
    [`secret set CLOUDFLARE_API_TOKEN --env production --repo github.com/${REPO}`, MADE.value],
    [`variable set CLOUDFLARE_ACCOUNT_ID --env production --repo github.com/${REPO}`, run.account],
  ]);

  const rights = ["Workers Scripts Write", "Workers Routes Write", kind.right];

  expect(JSON.parse(stdout)).toEqual({ id: MADE.id, name: NAME, rights });

  for (const text of [NAME, run.account, ZONE.name, REPO, ...rights]) {
    expect(stderr).toContain(text);
  }

  // The value is in no file of the project. The search itself has to work.
  const search = (text: string) =>
    spawnSync("grep", ["-rlF", "--exclude-dir=node_modules", text, run.product.app], {
      encoding: "utf8",
    }).stdout;

  expect(search(MADE.value)).toBe("");
  expect(search("runDeployToken")).toContain("deploy-token.ts");
});

const editDomains = (domains: string) => {
  const path = join(run.product.app, "cloudflare.config.ts");
  const text = readFileSync(path, "utf8").replace(/domains: \["[^\]]*\]/u, () => domains);

  writeFileSync(path, text);
};

describe("a run", () => {
  beforeEach(async () => {
    run = await startTokenRun(database);
  });

  it.each([
    ["a typed yes", { typed: "yes" }, 0, 1],
    ["another answer", { typed: "no" }, 1, 0],
    ["nobody there", {}, 2, 0],
    ["a wrong argument", { args: ["--force", "--yes"] }, 2, 0],
    ["a pipeline", { args: ["--yes"], env: { CI: "true" } }, 1, 0],
  ])("ends with the right code after %s", async (_name, options, code, made) => {
    const { status, output, stdout } = await run.start(options);

    expect({ status, output }).toMatchObject({ status: code });
    expect(stdout === "").toBe(code !== 0);
    expect(run.created).toHaveLength(made);
  });

  it("asks nothing in a pipeline, neither GitHub nor Cloudflare", async () => {
    const { stderr } = await run.start({ args: ["--yes"], env: { CI: "1" } });

    expect(stderr).toContain("Only a person runs this");
    expect(run.log()).toEqual([]);
  });

  it.each([
    ["CLOUDFLARE_API_TOKEN", "", "CLOUDFLARE_API_TOKEN has no value."],
    ["CLOUDFLARE_ACCOUNT_ID", "", "CLOUDFLARE_ACCOUNT_ID must be the ID"],
    ["CLOUDFLARE_ACCOUNT_ID", "../x", "CLOUDFLARE_ACCOUNT_ID must be the ID"],
    ["PATH", "/nowhere", "gh is not installed."],
  ])("makes nothing with %s set to '%s'", async (name, value, sentence) => {
    const { status, stderr } = await run.start({ args: ["--yes"], env: { [name]: value } });

    expect(status).toBe(1);
    expect(stderr).toContain(sentence);
    expect(run.log()).toEqual([]);
  });

  // The number is how many checks of `gh` ran.
  it.each([
    ["--version", 'echo "gh version 2.24.3 (2023-03-09)"; exit 0', "gh is too old.", 1],
    ["--version", 'echo "gh version 1.99.0 (2021-01-01)"; exit 0', "gh is too old.", 1],
    ["auth", "exit 1", "gh is not logged in to github.com.", 2],
    ["repo", "exit 1", "gh finds no GitHub repo", 3],
    ["repo", "echo '{}'; exit 0", "gh finds no GitHub repo", 3],
    [
      "repo",
      `echo '{"nameWithOwner":"a/b","isPrivate":true,"url":"https://git.example/a/b"}'; exit 0`,
      "is not on github.com",
      3,
    ],
    ["api", 'echo "gh: Not Found (HTTP 404)" >&2; exit 1', "has no environment production", 4],
    ["api", 'echo "gh: Forbidden (HTTP 403)" >&2; exit 1', "GitHub Free has no environments", 4],
    ["api", 'echo "error connecting" >&2; exit 1', "GitHub did not say", 4],
  ])("makes nothing when gh %s runs: %s", async (command, script, sentence, checks) => {
    run.onGh(command, script);

    const { status, stderr } = await run.start();

    expect(status).toBe(1);
    expect(stderr).toContain(sentence);
    expect(run.log()).toEqual(CHECKED.slice(0, checks));
  });

  it.each([
    ["zones", 403, "Zone Read"],
    ["groups", 403, "Account API Tokens Write"],
    ["list", 503, "Try again in a few minutes."],
  ] as const)("makes nothing when Cloudflare refuses %s with %i", async (step, code, sentence) => {
    run.fail(step, code);

    const { status, stderr } = await run.start();

    expect(status).toBe(1);
    expect(stderr).toContain(sentence);
    expect(run.log()).toEqual(CHECKED);
  });

  it.each([
    ["no zone", `domains: ["app.other.invalid"]`, "no zone for app.other.invalid"],
    ["no domain", "domains: []", "names no domain"],
    ["the placeholder", `domains: ["app.${PLACEHOLDERS[0]}"]`, "still has the placeholder"],
  ])("makes nothing with %s", async (_name, domains, sentence) => {
    editDomains(domains);

    const { status, stderr } = await run.start();

    expect(status).toBe(1);
    expect(stderr).toContain(sentence);
    expect(run.log()).toEqual(CHECKED);
  });

  it.each([
    ["no group", () => [], "Cloudflare has no right with the name"],
    [
      "two groups",
      (found: TokenRun["groups"][number]) => [found, { ...found, id: "id-second" }],
      "more than one right with the name",
    ],
    [
      "one that is not selectable",
      (found: TokenRun["groups"][number]) => [{ ...found, is_selectable: false }],
      "may not give the right",
    ],
    [
      "one with another scope",
      (found: TokenRun["groups"][number]) => [{ ...found, scopes: ["com.cloudflare.api.user"] }],
      "Cloudflare has no right with the name",
    ],
  ])("makes nothing when a right resolves to %s", async (_name, change, sentence) => {
    const at = run.groups.findIndex(({ name }) => name === right);

    run.groups.splice(at, 1, ...run.groups.slice(at, at + 1).flatMap(change));

    const { status, stderr } = await run.start();

    expect(status).toBe(1);
    expect(stderr).toContain(sentence);
    expect(stderr).toContain(right);
    expect(run.log()).toEqual(CHECKED);
  });
});
