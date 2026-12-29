import { beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";

import { asGithubShows, RULESET_FILE, setUp, WANTED } from "../support/cloudflare-github-state.ts";
import { type GithubRun, startGithubRun } from "../support/cloudflare-github.ts";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const POLICIES = "/environments/production/deployment-branch-policies";
const WORKFLOW = "PUT /actions/permissions/workflow";
const PINNING = "PUT /actions/permissions";

let run: GithubRun;

beforeAll(async () => {
  run = await startGithubRun();

  return () => run.stop();
});

beforeEach(() => run.reset());

const change = (fields: GithubRun["held"]["repo"]) => {
  run.held.repo = { ...run.held.repo, ...fields };
};

const refuseRead = (path: string, status: number, message: string) => () =>
  run.refuse(`GET ${path}`, { status, message });

it.each([
  ["the login is not an admin", () => change({ permissions: { admin: false } }), "not an admin"],
  [
    "the login lacks the right",
    refuseRead("/actions/permissions/workflow", 403, "Resource not accessible"),
    "may not see the settings",
  ],
  [
    "GitHub hides the settings from the login",
    refuseRead("/actions/permissions/workflow", 404, "Not Found"),
    "may not see the settings",
  ],
  [
    "the login may not see the environment",
    refuseRead("/environments/production", 403, "Resource not accessible"),
    "may not see the settings",
  ],
  [
    "the default branch is not main",
    () => change({ default_branch: "trunk" }),
    "The default branch is trunk. It must be main",
  ],
  [
    "a private repo is on GitHub Free",
    () => {
      change({ private: true });
      refuseRead("/rulesets", 403, "Upgrade to GitHub Pro")();
    },
    "GitHub Free has no rulesets and no environments",
  ],
  [
    "GitHub hides who may bypass the ruleset",
    () => {
      const { bypass_actors: _hidden, ...shown } = asGithubShows(WANTED);

      run.held.rulesets = [shown];
    },
    "with who may bypass it could not be read",
  ],
  [
    "the login may not see the Dependabot alerts",
    refuseRead("/vulnerability-alerts", 403, "Resource not accessible"),
    "may not see the settings",
  ],
  [
    "GitHub cannot say whether the Dependabot alerts are on",
    refuseRead("/vulnerability-alerts", 502, "Bad"),
    "GitHub did not show Dependabot alerts.",
  ],
  ["GitHub is down", refuseRead("/actions/permissions", 502, "Bad"), "GitHub did not show"],
  [
    "the ruleset of the project cannot be read",
    () => run.product.write(RULESET_FILE, "{}"),
    "is no ruleset that this command can read",
  ],
])("writes nothing when %s", async (_name, breakIt, sentence) => {
  breakIt();

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain(sentence);
  expect(run.writes()).toEqual([]);
});

it.each([
  ["a typed yes", { typed: "yes" }, 0, 7],
  ["another answer", { typed: "no" }, 1, 0],
  ["nobody there", {}, 2, 0],
  ["a wrong argument", { args: ["--force", "--yes"] }, 2, 0],
])("ends with the right code after %s", async (_name, options, code, writes) => {
  const { status, output, stdout } = await run.start(options);

  expect({ status, output }).toMatchObject({ status: code });
  expect(stdout === "").toBe(code !== 0);
  expect(run.writes()).toHaveLength(writes);
});

it.each([
  { CI: "1" },
  { CI: "true", GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch" },
])("starts no gh in a pipeline with %j", async (env) => {
  const { status, stderr } = await run.start({ args: ["--yes"], env });

  expect(status).toBe(1);
  expect(stderr).toContain("Only a person runs this");
  expect(run.gh.calls()).toEqual([]);
});

const NO_PRODUCT = { status: 422, message: "Secret scanning is not available" };

it("goes on with a note when a private repo cannot have secret scanning", async () => {
  change({ private: true });
  run.refuse("PATCH ", NO_PRODUCT);

  const { status, stdout, stderr } = await run.start();

  expect(status).toBe(0);
  expect(stderr).toContain("Note: secret scanning and push protection are not on.");
  expect(JSON.parse(stdout).notPossible).toEqual(["secret scanning and push protection"]);
  expect(run.writes().slice(-2)).toEqual([WORKFLOW, PINNING]);
});

it("fails when a public repo refuses secret scanning", async () => {
  run.refuse("PATCH ", NO_PRODUCT);

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain("GitHub did not set secret scanning and push protection.");
  expect(run.writes().at(-1)).toBe("PATCH ");
});

const LOCKED = { status: 409, message: "Conflict" };

it.each([
  [
    "the rights of GITHUB_TOKEN",
    WORKFLOW,
    () => {
      run.held.workflow = {
        default_workflow_permissions: "read",
        can_approve_pull_request_reviews: false,
      };
    },
  ],
  [
    "the pinning of actions",
    PINNING,
    () => {
      run.held.actions = { enabled: true, sha_pinning_required: true };
    },
  ],
])("takes %s from an organisation that locks it only when it is right", async (name, at, fix) => {
  run.refuse(at, LOCKED);

  const wrong = await run.start();

  expect({ status: wrong.status, stdout: wrong.stdout }).toEqual({ status: 1, stdout: "" });
  expect(wrong.stderr).toContain(`The organisation locks ${name}, and it is not right.`);
  expect(run.writes().at(-1)).toBe(PINNING);

  run.refuse(at, { ...LOCKED, first: fix });

  const right = await run.start();

  expect(right.status).toBe(0);
  expect(right.stderr).toContain(`Note: the organisation locks ${name}, and it is right already.`);
  expect(JSON.parse(right.stdout).unchanged).toContain(name);
});

it("stops at a write that fails, and says what is set", async () => {
  run.refuse(`POST ${POLICIES}`, { status: 500, message: "Server Error" });

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("Server Error");
  expect(stderr).toContain("\nSet: the ruleset main.\n");
  expect(stderr).toContain("Not set, or only in part: the environment production, secret");
  expect(stderr).toContain("Run it again");
  expect(run.writes().at(-1)).toBe(`POST ${POLICIES}`);
});

it("deletes no branch when main could not be added", async () => {
  setUp(run.held);
  run.held.policies = [{ id: 11, name: "release/*", type: "branch" }];
  run.refuse(`POST ${POLICIES}`, { status: 500, message: "Server Error" });

  expect((await run.start()).status).toBe(1);
  expect(run.held.policies).toHaveLength(1);
});

it("says why when GitHub refuses to turn the Dependabot alerts on", async () => {
  setUp(run.held);
  run.held.alerts = false;
  run.refuse("PUT /vulnerability-alerts", { status: 403, message: "Must have admin rights" });

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain("Must have admin rights");
  expect(run.held.alerts).toBe(false);
});

it.each([
  ["PUT /rulesets/7", "the ruleset main"],
  [`DELETE ${POLICIES}/11`, "the environment production"],
  ["PATCH ", "secret scanning and push protection"],
  ["PUT /vulnerability-alerts", "Dependabot alerts"],
  [WORKFLOW, "the rights of GITHUB_TOKEN"],
  [PINNING, "the pinning of actions"],
])("sees that %s did not stick", async (request, name) => {
  run.held.rulesets = [asGithubShows({ ...WANTED, enforcement: "disabled" })];
  run.held.environment = {
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  };
  run.held.policies = [{ id: 11, name: "release/*", type: "branch" }];
  run.forget(request);

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain(`this is still not right: ${name}. Run it again`);
});

const GONE = {
  protection_rules: [{ type: "wait_timer", wait_timer: 30 }],
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
};

it.each([
  ["drops", () => {}, "shows the reviewer User 41, the reviewer Team 42. Look"],
  [
    "does not show",
    refuseRead("/environments/production", 502, "Bad"),
    "shows the wait timer of 30 minutes, the reviewer User 41, the reviewer Team 42. Look",
  ],
])("names what a person added that GitHub %s after the PUT", async (_name, then, sentence) => {
  setUp(run.held);
  run.held.environment = {
    protection_rules: [
      ...GONE.protection_rules,
      {
        type: "required_reviewers",
        prevent_self_review: false,
        reviewers: [
          { type: "User", reviewer: { id: 41 } },
          { type: "Team", reviewer: { id: 42 } },
        ],
      },
    ],
    deployment_branch_policy: null,
  };
  run.refuse("PUT /environments/production", {
    status: 200,
    message: "",
    first: () => {
      run.held.environment = GONE;
      then();
    },
  });

  const { status, stdout, stderr } = await run.start();

  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr).toContain("the environment production is still not right: GitHub no longer");
  expect(stderr).toContain(sentence);
});

it("shows every problem that GitHub names, in each of its shapes", async () => {
  run.refuse("POST /rulesets", {
    status: 422,
    message: "Validation Failed",
    errors: [
      "Plain words",
      { resource: "Ruleset", field: "rules", code: "invalid" },
      { resource: "Ruleset", code: "custom", message: "A full sentence" },
      { resource: "Ruleset" },
    ],
  });

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain(
    "gh: Validation Failed (HTTP 422) Plain words rules invalid A full sentence\n",
  );
});

it("says so when nobody can check the writes", async () => {
  run.refuse(PINNING, {
    status: 409,
    message: "x",
    first: () => refuseRead("", 502, "Bad")(),
  });

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain("nobody has checked them");
});

it("hides the login of gh when gh says it", async () => {
  run.gh.on("api", 'echo "gh: bad $GH_TOKEN and $GITHUB_TOKEN (HTTP 500)" >&2; exit 1');

  const { status, stderr } = await run.start();

  expect(status).toBe(1);
  expect(stderr).toContain("bad <GH_TOKEN> and <GITHUB_TOKEN>");
});

it("gives gh no name of the shell that changes what it does", async () => {
  await run.start();

  const envs = run.gh.calls().map(({ env }) => env);

  expect(envs).not.toEqual([]);
  expect(envs.filter((env) => /^(?:GH_DEBUG|DEBUG|GH_HOST|GH_REPO)=/mu.test(env))).toEqual([]);
});
