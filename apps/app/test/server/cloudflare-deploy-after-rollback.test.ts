import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type RollbackRuns,
  AFTER,
  CREATED,
  HUNDRED,
  LINK,
  RUNS,
  listOf,
  madeAt,
  pageOf,
  partOf,
  rollback,
  startRollbackRuns,
} from "../support/cloudflare-rollback-runs.ts";

vi.setConfig({ testTimeout: 30_000 });

describe("a deploy after a rollback", () => {
  let github: RollbackRuns;

  beforeEach(async () => {
    github = await startRollbackRuns();
  });

  afterEach(() => github.stop());

  it.each([
    ["no rollback", []],
    ["a rollback that finished before this run was made", [rollback()]],
    ["a rollback on another branch", [rollback({ head_branch: "fix", updated_at: AFTER })]],
    ["a rollback with no branch", [rollback({ head_branch: null, updated_at: AFTER })]],
    ["a run of another event", [rollback({ event: "push", updated_at: AFTER })]],
  ])("goes on with %s", async (_, runs) => {
    github.answers.set(pageOf(1), listOf(...runs));

    expect(await github.runGuard()).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(github.asked).toEqual([RUNS, pageOf(1)]);
  });

  it("asks for the JSON of GitHub, with the token", async () => {
    await github.runGuard();

    const sent = { accept: "application/vnd.github+json", authorization: `Bearer ${github.token}` };

    expect(github.headers).toEqual([sent, sent]);
  });

  it("asks for the run and the repo of its settings", async () => {
    const run = "/repos/other-team/app.two/actions/runs/901";
    const list = pageOf(1).replace("acme/notes", "other-team/app.two");

    github.answers.clear();
    github.answers.set(run, madeAt(CREATED));
    github.answers.set(list, listOf());

    const env = { GITHUB_REPOSITORY: "other-team/app.two", GITHUB_RUN_ID: "901" };

    expect(await github.runGuard(env)).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(github.asked).toEqual([run, list]);
  });

  it.each([
    ["made after this run", { created_at: AFTER, updated_at: AFTER }],
    ["made before this run and ended after it", { updated_at: AFTER }],
    ["that ended in the same second", { updated_at: CREATED }],
    ["with the end success", { conclusion: "success", updated_at: AFTER }],
    ["with the end failure", { conclusion: "failure", updated_at: AFTER }],
    ["with the end cancelled", { conclusion: "cancelled", updated_at: AFTER }],
    ["with the end skipped", { conclusion: "skipped", updated_at: AFTER }],
    ["with the end timed_out", { conclusion: "timed_out", updated_at: AFTER }],
  ])("stops for a rollback %s, and names it", async (_, changes) => {
    github.answers.set(pageOf(1), listOf(rollback(), rollback(changes)));

    const { status, stdout } = await github.runGuard();

    expect(status).toBe(1);
    expect(stdout).toBe(
      `::error::Nothing was deployed. A rollback ended after this run began: ${LINK} Push a new commit.\n`,
    );
  });

  it.each(["queued", "in_progress", "waiting", "pending", "requested", null])(
    "stops for a rollback with the status %s, also with an old time",
    async (state) => {
      github.answers.set(pageOf(1), listOf(rollback({ status: state, conclusion: null })));

      const { status, stdout } = await github.runGuard();

      expect(status).toBe(1);
      expect(stdout).toBe(
        `::error::Nothing was deployed. A rollback is not finished: ${LINK} After it, push a new commit.\n`,
      );
    },
  );

  it("stops for a rollback on the second page", async () => {
    github.answers.set(pageOf(1), partOf(101, ...HUNDRED));
    github.answers.set(pageOf(2), partOf(101, rollback({ updated_at: AFTER })));

    const { status, stdout } = await github.runGuard();

    expect(status).toBe(1);
    expect(stdout).toContain(LINK);
  });

  it("stops for a rollback on the third page", async () => {
    github.answers.set(pageOf(1), partOf(201, ...HUNDRED));
    github.answers.set(pageOf(2), partOf(201, ...HUNDRED));
    github.answers.set(pageOf(3), partOf(201, rollback({ updated_at: AFTER })));

    const { status, stdout } = await github.runGuard();

    expect(status).toBe(1);
    expect(stdout).toContain(LINK);
    expect(github.asked).toEqual([RUNS, pageOf(1), pageOf(2), pageOf(3)]);
  });

  it("stops for the last rollback of a page, after runs that do not count", async () => {
    github.answers.set(
      pageOf(1),
      listOf(
        rollback({ head_branch: "fix" }),
        rollback({ event: "push" }),
        rollback(),
        rollback({ head_branch: null }),
        rollback({ updated_at: AFTER }),
      ),
    );

    const { status, stdout } = await github.runGuard();

    expect(status).toBe(1);
    expect(stdout).toContain(LINK);
  });

  it("asks for one more page after a full one, and goes on when that is empty", async () => {
    github.answers.set(pageOf(1), partOf(100, ...HUNDRED));
    github.answers.set(pageOf(2), partOf(100));

    expect(await github.runGuard()).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(github.asked).toEqual([RUNS, pageOf(1), pageOf(2)]);
  });

  it("stops when GitHub gives fewer runs than it counts", async () => {
    github.answers.set(pageOf(1), partOf(101, rollback()));

    expect(await github.runGuard()).toEqual({
      status: 1,
      stdout:
        "::error::Nothing was deployed. GitHub gave 1 of 101 runs of rollback.yml. Run this job again.\n",
      stderr: "",
    });
  });

  it("stops when one run is missing, after a full page", async () => {
    github.answers.set(pageOf(1), partOf(102, ...HUNDRED));
    github.answers.set(pageOf(2), partOf(102, rollback()));

    expect(await github.runGuard()).toEqual({
      status: 1,
      stdout:
        "::error::Nothing was deployed. GitHub gave 101 of 102 runs of rollback.yml. Run this job again.\n",
      stderr: "",
    });
  });

  it("reads ten pages at most", async () => {
    const pages = Array.from({ length: 10 }, (_, index) => pageOf(index + 1));

    for (const page of pages) {
      github.answers.set(page, partOf(5000, ...HUNDRED));
    }

    const { status, stdout } = await github.runGuard();

    expect(status).toBe(1);
    expect(stdout).toContain("this step reads 10 pages of 100");
    expect(github.asked).toEqual([RUNS, ...pages]);
  });
});
