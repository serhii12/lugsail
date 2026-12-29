import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { PLACEHOLDERS } from "../../scripts/placeholders.ts";
import { REPO } from "../support/cloudflare-gh.ts";
import {
  CHECKED,
  DATABASES,
  DONE,
  MADE,
  NAME,
  startTokenRun,
  type TokenRun,
  ZONE,
} from "../support/cloudflare-token.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const [{ database, right } = { database: "", right: "" }] = DATABASES;

let run: TokenRun;

it.each(DATABASES)("makes the token for $database and hands it to GitHub", async (kind) => {
  const single = await startTokenRun(kind.database);

  try {
    const { status, output, stdout, stderr } = await single.start();

    expect({ status, output }).toMatchObject({ status: 0 });
    expect(single.created).toEqual([
      {
        name: NAME,
        policies: [
          {
            effect: "allow",
            resources: { [`com.cloudflare.api.account.${single.account}`]: "*" },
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
    expect(single.log()).toEqual(DONE);
    expect(single.ghCalls().map(({ args, stdin }) => [args.join(" "), stdin])).toEqual([
      ["--version", ""],
      ["auth status --hostname github.com", ""],
      [`repo view https://github.com/${REPO}.git --json nameWithOwner,isPrivate,url`, ""],
      [`api --hostname github.com repos/${REPO}/environments/production`, ""],
      [
        `variable set CLOUDFLARE_ACCOUNT_ID --env production --repo github.com/${REPO}`,
        single.account,
      ],
      [`secret set CLOUDFLARE_API_TOKEN --env production --repo github.com/${REPO}`, MADE.value],
    ]);

    const rights = ["Workers Scripts Write", "Workers Routes Write", kind.right];

    expect(JSON.parse(stdout)).toEqual({ id: MADE.id, name: NAME, rights });

    for (const text of [NAME, single.account, ZONE.name, REPO, ...rights]) {
      expect(stderr).toContain(text);
    }

    const search = (text: string) =>
      spawnSync("grep", ["-rlF", "--exclude-dir=node_modules", text, single.product.app], {
        encoding: "utf8",
      }).stdout;

    expect(search(MADE.value)).toBe("");
    expect(search("runDeployToken")).toContain("deploy-token.ts");
  } finally {
    await single.stop();
  }
});

const editDomains = (domains: string) => {
  const path = join(run.product.app, "cloudflare.config.ts");
  const text = readFileSync(path, "utf8").replace(/domains: \["[^\]]*\]/u, () => domains);

  writeFileSync(path, text);
};

describe("a run", () => {
  beforeAll(async () => {
    run = await startTokenRun(database);

    return () => run.stop();
  });

  beforeEach(() => run.reset());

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

  it.each([
    { CI: "1" },
    { CI: "true", GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch" },
  ])("asks neither GitHub nor Cloudflare in a pipeline with %j", async (env) => {
    const { status, stderr } = await run.start({ args: ["--yes"], env });

    expect(status).toBe(1);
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

  it("makes nothing when the domains are in two zones", async () => {
    run.addZone("second.invalid");
    editDomains(`domains: ["app.${ZONE.name}", "app.second.invalid"]`);

    const { status, stderr } = await run.start();

    expect(status).toBe(1);
    expect(stderr).toContain("in more than one zone");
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
