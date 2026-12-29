import { beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { REPO } from "../support/cloudflare-gh.ts";
import { asGithubShows, setUp, WANTED, withRule } from "../support/cloudflare-github-state.ts";
import { type GithubRun, startGithubRun } from "../support/cloudflare-github.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const ALL = [
  "the ruleset main",
  "the environment production",
  "secret scanning and push protection",
  "Dependabot alerts",
  "the rights of GITHUB_TOKEN",
  "the pinning of actions",
];

const POLICIES = "/environments/production/deployment-branch-policies";
const BY_NAME = { protected_branches: false, custom_branch_policies: true };

const EVERY_WRITE = [
  "POST /rulesets",
  "PUT /environments/production",
  `POST ${POLICIES}`,
  "PATCH ",
  "PUT /vulnerability-alerts",
  "PUT /actions/permissions/workflow",
  "PUT /actions/permissions",
];

let run: GithubRun;

beforeAll(async () => {
  run = await startGithubRun();

  return () => run.stop();
});

beforeEach(() => run.reset());

const bodyOf = (request: string) =>
  run
    .asked()
    .flatMap((asked) =>
      asked.request === request ? [asked.body === "" ? null : JSON.parse(asked.body)] : [],
    );

it("sets all of a new repo, in order, and reads it back", async () => {
  const { status, output, stdout } = await run.start();

  expect({ status, output }).toMatchObject({ status: 0 });
  expect(JSON.parse(stdout)).toEqual({ repo: REPO, changed: ALL, unchanged: [], notPossible: [] });
  expect(run.writes()).toEqual(EVERY_WRITE);
  expect(EVERY_WRITE.map(bodyOf)).toEqual([
    [{ bypass_actors: [], ...WANTED }],
    [{ deployment_branch_policy: BY_NAME }],
    [{ name: "main", type: "branch" }],
    [
      {
        security_and_analysis: {
          secret_scanning: { status: "enabled" },
          secret_scanning_push_protection: { status: "enabled" },
        },
      },
    ],
    [null],
    [{ default_workflow_permissions: "read", can_approve_pull_request_reviews: false }],
    [{ enabled: true, allowed_actions: "selected", sha_pinning_required: true }],
  ]);

  for (const { headers, body } of run.asked()) {
    expect(headers).toEqual({
      host: "github.com",
      accept: "application/vnd.github+json",
      version: "2026-03-10",
      type: body === "" ? undefined : "application/json",
    });
  }

  const requests = run.asked().map(({ request }) => request);

  expect(requests.slice(requests.lastIndexOf("PUT /actions/permissions") + 1)).toEqual([
    "GET ",
    "GET /actions/permissions/workflow",
    "GET /rulesets",
    "GET /rulesets/7",
    "GET /environments/production",
    `GET ${POLICIES}`,
    "GET /vulnerability-alerts",
    "GET /actions/permissions",
  ]);
});

it("sends each body on stdin, and in no argument", async () => {
  await run.start();

  const writes = run.gh.calls().filter(({ stdin }) => stdin !== "");

  expect(writes).toHaveLength(EVERY_WRITE.length - 1);

  for (const { args, stdin } of writes) {
    expect(args.join(" ")).toContain("--input -");
    expect(args.filter((arg) => arg.includes("{") || stdin.includes(`"${arg}"`))).toEqual([]);
  }
});

it("changes nothing in a second run, and asks nobody", async () => {
  await run.start();

  const before = run.writes();
  const { status, stdout, stderr } = await run.start({});

  expect(status).toBe(0);
  expect(stderr).toContain("Nothing changed");
  expect(JSON.parse(stdout)).toEqual({ repo: REPO, changed: [], unchanged: ALL, notPossible: [] });
  expect(run.writes()).toEqual(before);
});

it("puts a ruleset back that drifted, and names what goes", async () => {
  setUp(run.held);

  const [ruleset = asGithubShows(WANTED)] = run.held.rulesets;

  run.held.rulesets = [
    { ...ruleset, id: 3, source_type: "Organization" },
    {
      ...ruleset,
      enforcement: "disabled",
      bypass_actors: [{ actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "always" }],
      rules: [{ type: "deletion" }, { type: "required_signatures" }],
    },
  ];

  const { status, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain("the enforcement disabled becomes active");
  expect(stderr).toContain("the bypass actor RepositoryRole 5 (always) will be removed");
  expect(stderr).toContain("the rule required_signatures will be removed");
  expect(stderr).toContain("the rule pull_request will be added");
  expect(run.writes()).toEqual(["PUT /rulesets/7"]);
  expect(run.held.rulesets.find(({ id }) => id === 7)).toEqual(asGithubShows(WANTED));
});

const CHECKS = "required_status_checks";

it.each([
  ["a check that is not enforced", CHECKS, { do_not_enforce_on_create: true }],
  ["another check", CHECKS, { required_status_checks: [{ context: "other" }] }],
  ["a late check", CHECKS, { strict_required_status_checks_policy: false }],
  ["another number of reviews", "pull_request", { required_approving_review_count: 1 }],
])("sees %s as a change of the ruleset", async (_name, type, change) => {
  setUp(run.held);
  run.held.rulesets = [withRule(type, change)];

  const { status, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain(`- the ruleset main:\n  - the rule ${type} will be as in .github`);
  expect(run.writes()).toEqual(["PUT /rulesets/7"]);
  expect(run.held.rulesets).toEqual([asGithubShows(WANTED)]);
});

const refs = (include: ReadonlyArray<string>, exclude: ReadonlyArray<string>) => ({
  conditions: { ref_name: { include, exclude } },
});

it.each([
  [
    "leaves main out",
    refs(["~DEFAULT_BRANCH"], ["refs/heads/main"]),
    "the exception for refs/heads/main will be removed",
  ],
  ["is for no branch", refs([], []), "the branch ~DEFAULT_BRANCH will be added"],
  ["is for tags", { target: "tag" }, "the target tag becomes branch"],
])("puts a ruleset back that %s", async (_name, change, sentence) => {
  setUp(run.held);
  run.held.rulesets = [asGithubShows({ ...WANTED, ...change })];

  const { status, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain(sentence);
  expect(run.writes()).toEqual(["PUT /rulesets/7"]);
  expect(run.held.rulesets).toEqual([asGithubShows(WANTED)]);
});

it("asks for the rulesets of the repo alone", async () => {
  await run.start();

  const lists = run.gh.calls().flatMap(({ args }) => args.filter((arg) => /rulesets\?/u.test(arg)));

  expect(lists).not.toEqual([]);
  expect(lists.filter((path) => !path.includes("?includes_parents=false&"))).toEqual([]);
});

it("turns GitHub Actions on when it is off, and says so", async () => {
  setUp(run.held);
  run.held.actions = { enabled: false, sha_pinning_required: true };

  const { status, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain("GitHub Actions is off, and will be on");
  expect(run.writes()).toEqual(["PUT /actions/permissions"]);
  expect(bodyOf("PUT /actions/permissions")).toEqual([
    { enabled: true, sha_pinning_required: true },
  ]);
});

it("turns push protection on when only secret scanning is on", async () => {
  setUp(run.held);
  run.held.repo = {
    ...run.held.repo,
    security_and_analysis: {
      secret_scanning: { status: "enabled" },
      secret_scanning_push_protection: { status: "disabled" },
    },
  };

  expect((await run.start()).status).toBe(0);
  expect(run.writes()).toEqual(["PATCH "]);
});

const ALERTS_READ_BACK = [
  "GET /vulnerability-alerts",
  "PUT /vulnerability-alerts",
  "GET /vulnerability-alerts",
];

const alertsAsked = () =>
  run
    .asked()
    .flatMap(({ request }) => (request.endsWith("/vulnerability-alerts") ? [request] : []));

it("turns only the Dependabot alerts on when the rest is right", async () => {
  setUp(run.held);
  run.held.alerts = false;

  const { status, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain("- Dependabot alerts:\n  - they will be on");
  expect(run.writes()).toEqual(["PUT /vulnerability-alerts"]);
  expect(alertsAsked()).toEqual(ALERTS_READ_BACK);
});

it("fails when GitHub still says that the Dependabot alerts are off", async () => {
  setUp(run.held);
  run.held.alerts = false;
  run.forget("PUT /vulnerability-alerts");

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("this is still not right: Dependabot alerts.");
  expect(alertsAsked()).toEqual(ALERTS_READ_BACK);
});

it("keeps the reviewers and the timer of an environment", async () => {
  setUp(run.held);
  run.held.environment = {
    protection_rules: [
      { id: 1, node_id: "n", type: "wait_timer", wait_timer: 30 },
      {
        id: 2,
        node_id: "n",
        type: "required_reviewers",
        prevent_self_review: true,
        reviewers: [
          { type: "User", reviewer: { id: 41, login: "someone" } },
          { type: "Team", reviewer: { id: 42, slug: "crew" } },
        ],
      },
    ],
    deployment_branch_policy: null,
  };

  expect((await run.start()).status).toBe(0);
  expect(run.writes()).toEqual(["PUT /environments/production", `POST ${POLICIES}`]);
  expect(bodyOf("PUT /environments/production")).toEqual([
    {
      wait_timer: 30,
      prevent_self_review: true,
      reviewers: [
        { type: "User", id: 41 },
        { type: "Team", id: 42 },
      ],
      deployment_branch_policy: BY_NAME,
    },
  ]);
});

it("adds main before it deletes the others, and names each one", async () => {
  setUp(run.held);
  run.held.policies = [
    { id: 11, name: "release/*", type: "branch" },
    { id: 12, name: "main", type: "tag" },
  ];

  const { status, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain("the branch release/* will be deleted");
  expect(stderr).toContain("the tag main will be deleted");
  expect(run.writes()).toEqual([
    `POST ${POLICIES}`,
    `DELETE ${POLICIES}/11`,
    `DELETE ${POLICIES}/12`,
  ]);
  expect(run.held.policies).toEqual([{ id: 900, name: "main", type: "branch" }]);
});

it("finds the extra branches on every page", async () => {
  setUp(run.held);
  run.held.policies = [
    { id: 1, name: "main", type: "branch" },
    ...Array.from({ length: 99 }, (_, index) => ({ id: index + 2, name: "main", type: "branch" })),
    { id: 200, name: "last", type: "branch" },
  ];

  expect((await run.start()).status).toBe(0);
  expect(run.writes()).toEqual([`DELETE ${POLICIES}/200`]);
});
