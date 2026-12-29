import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type Answer,
  type Run,
  type RollbackRuns,
  BEFORE,
  CREATED,
  FAST_CLOCK,
  HUNDRED,
  RUNS,
  UNREADABLE,
  listOf,
  madeAt,
  pageOf,
  partOf,
  rollback,
  startRollbackRuns,
} from "../support/cloudflare-rollback-runs.ts";

vi.setConfig({ testTimeout: 30_000 });

describe("what GitHub answers a deploy", () => {
  let github: RollbackRuns;

  beforeEach(async () => {
    github = await startRollbackRuns();
  });

  afterEach(() => github.stop());

  it.each([
    ["the list is an empty text", { total_count: 0, workflow_runs: "" }],
    ["the list is an object", { total_count: 0, workflow_runs: {} }],
    ["a run is null", { total_count: 1, workflow_runs: [null] }],
    ["there is no count", { workflow_runs: [] }],
    ["the count is a text", { total_count: "0", workflow_runs: [] }],
  ])("stops when %s", async (_, body) => {
    github.answers.set(pageOf(1), { text: JSON.stringify(body) });

    expect(await github.runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });
  });

  describe.each([RUNS, pageOf(1)])("with a bad answer of %s", (path) => {
    const countAsked = () => github.asked.filter((one) => one === path).length;

    it.each([500, 503])("tries once more on HTTP %i, then stops", async (code) => {
      github.answers.set(path, { ...github.answers.get(path)!, status: code });

      const { status, stdout } = await github.runGuard();

      expect(status).toBe(1);
      expect(stdout).toBe(
        `::error::Nothing was deployed. GitHub answered ${code}. Run this job again.\n`,
      );
      expect(countAsked()).toBe(2);
    });

    it.each([400, 401, 403, 404, 429])("stops at once on HTTP %i", async (code) => {
      github.answers.set(path, { ...github.answers.get(path)!, status: code });

      const { status, stdout } = await github.runGuard();

      expect(status).toBe(1);
      expect(stdout).toBe(
        `::error::Nothing was deployed. GitHub answered ${code}. Run this job again.\n`,
      );
      expect(countAsked()).toBe(1);
    });

    it.each([
      ["no JSON, with the token in it", "Bearer made-up-token-of-this-test", 2],
      ["nothing", "", 2],
      ["null", "null", 1],
      ["no field", "{}", 1],
    ])("stops on a body with %s", async (_, body, tries) => {
      github.answers.set(path, { text: body });

      expect(await github.runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });
      expect(countAsked()).toBe(tries);
    });

    it.each<[string, Answer]>([
      ["HTTP 502", { status: 502, text: "" }],
      ["a body that is no JSON", { text: "<html>" }],
      ["a connection that breaks off", { text: "", fault: "breaks off" }],
    ])("goes on when the second try is good, after %s", async (_, first) => {
      github.firstAnswers.set(path, first);

      expect(await github.runGuard()).toEqual({ status: 0, stdout: "", stderr: "" });
      expect(countAsked()).toBe(2);
    });

    it("gives an answer that never comes 10 seconds, two times", async () => {
      github.answers.set(path, { text: "", fault: "hangs" });

      const { status, stdout, stderr } = await github.runGuard(FAST_CLOCK);

      expect({ status, stdout }).toEqual({ status: 1, stdout: UNREADABLE });
      expect(stderr.endsWith("limit 10000\npause 2000\nlimit 10000\n")).toBe(true);
      expect(countAsked()).toBe(2);
    });
  });

  it("ends before the minute of its step, also when each page is slow", async () => {
    for (let page = 1; page <= 7; page += 1) {
      github.firstAnswers.set(pageOf(page), { text: "", fault: "hangs" });
      github.answers.set(pageOf(page), page === 7 ? partOf(600) : partOf(600, ...HUNDRED));
    }

    const { status, stdout } = await github.runGuard(FAST_CLOCK);

    expect({ status, stdout }).toEqual({ status: 1, stdout: UNREADABLE });
    // Page 4 ends after 45 seconds, so a fifth page would mean a longer limit.
    expect(github.asked).not.toContain(pageOf(5));
    expect(github.asked).not.toContain(pageOf(7));
  });

  it.each([
    ["GH_TOKEN", ""],
    ["GITHUB_API_URL", ""],
    ["GITHUB_REPOSITORY", ""],
    ["GITHUB_REPOSITORY", "notes"],
    ["GITHUB_REPOSITORY", "acme/notes/more"],
    ["GITHUB_REPOSITORY", "acme/no tes"],
    ["GITHUB_RUN_ID", ""],
    ["GITHUB_RUN_ID", "77a"],
  ])("asks nothing when %s is '%s'", async (name, value) => {
    const stopped = {
      status: 1,
      stdout: `::error::Nothing was deployed. ${name} is missing or not right.\n`,
      stderr: "",
    };

    expect(await github.runGuard({ [name]: value })).toEqual(stopped);
    expect(await github.runGuard({ [name]: undefined })).toEqual(stopped);
    expect(github.asked).toEqual([]);
  });

  it.each([
    undefined,
    null,
    "",
    "soon",
    5,
    [BEFORE],
    "2026-03-01",
    "2026-03-01T10:00:00",
    "2026-13-40T10:00:00Z",
  ])("stops when a time is %j, of this run or of the rollback", async (time) => {
    github.answers.set(RUNS, madeAt(time));

    expect(await github.runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });

    github.answers.set(RUNS, madeAt(CREATED));
    github.answers.set(pageOf(1), listOf(rollback({ updated_at: time })));

    expect(await github.runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });
  });

  it.each(["head_branch", "event"])("stops when a run has no %s", async (field) => {
    github.answers.set(pageOf(1), listOf(rollback({ [field]: undefined })));

    expect(await github.runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });
  });

  it.each<Run>([
    { head_branch: 12 },
    { head_branch: {} },
    { event: 12 },
    { event: {} },
    { event: null },
    { event: "" },
  ])("stops when a run has %j", async (changes) => {
    github.answers.set(pageOf(1), listOf(rollback(changes)));

    expect(await github.runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });
  });

  it("stops when GitHub cannot be reached", async () => {
    expect(await github.runGuard({ GITHUB_API_URL: "http://127.0.0.1:1" })).toEqual({
      status: 1,
      stdout: UNREADABLE,
      stderr: "",
    });
  });

  it("does not show a token that a header cannot hold", async () => {
    expect(await github.runGuard({ GH_TOKEN: `${github.token}\n${github.token}` })).toEqual({
      status: 1,
      stdout: UNREADABLE,
      stderr: "",
    });
  });
});
