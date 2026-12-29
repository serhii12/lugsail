import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { parse } from "yaml";

const TOKEN = "made-up-token-of-this-test";
const RUNS = "/repos/acme/notes/actions/runs/77";
const ROLLBACKS = "/repos/acme/notes/actions/workflows/rollback.yml/runs";
const LINK = "https://github.example/acme/notes/actions/runs/5";

const CREATED = "2026-03-02T10:00:00Z";
const BEFORE = "2026-03-02T09:59:59Z";
const AFTER = "2026-03-02T10:00:01Z";

const { jobs } = Schema.decodeUnknownSync(
  Schema.Struct({
    jobs: Schema.Struct({
      deploy: Schema.Struct({
        steps: Schema.Array(
          Schema.Struct({
            name: Schema.optionalKey(Schema.String),
            run: Schema.optionalKey(Schema.String),
          }),
        ),
      }),
    }),
  }),
)(parse(readFileSync(join(import.meta.dirname, "../../../../.github/workflows/ci.yml"), "utf8")));

const script = jobs.deploy.steps.find(({ name }) => name === "Stop after a rollback")?.run ?? "";

interface Answer {
  readonly status?: number;
  readonly text: string;
  readonly next?: string;
}

interface Run {
  readonly head_branch?: string | null | undefined;
  readonly event?: string | undefined;
  readonly status?: string | null;
  readonly conclusion?: string | null;
  readonly created_at?: string;
  readonly updated_at?: string | number | null | undefined;
}

const rollback = (changes: Run = {}) => ({
  html_url: LINK,
  head_branch: "main",
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
  created_at: "2026-03-02T09:00:00Z",
  updated_at: BEFORE,
  ...changes,
});

const listOf = (...runs: ReadonlyArray<Run>): Answer => ({
  text: JSON.stringify({ total_count: runs.length, workflow_runs: runs }),
});

const madeAt = (time: Run["updated_at"]): Answer => ({
  text: JSON.stringify({ created_at: time }),
});

describe("a deploy after a rollback", () => {
  let server: Server;
  let origin: string;
  let answers: Map<string, Answer>;
  let asked: { path: string; authorization: string | undefined }[];

  beforeEach(async () => {
    answers = new Map([
      [RUNS, madeAt(CREATED)],
      [`${ROLLBACKS}?per_page=100`, listOf()],
    ]);
    asked = [];

    server = createServer((request, response) => {
      const path = request.url ?? "";
      const answer: Answer = answers.get(path) ?? { status: 404, text: "{}" };

      asked.push({ path, authorization: request.headers.authorization });
      response.statusCode = answer.status ?? 200;

      if (answer.next !== undefined) {
        response.setHeader(
          "link",
          `<${origin}/first>; rel="first", <${origin}${answer.next}>; rel="next"`,
        );
      }

      response.end(answer.text);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });

    const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))(
      server.address(),
    );

    origin = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
  });

  const runGuard = async (env: Readonly<Record<string, string>> = {}) => {
    const child = spawn("bash", ["-e", "-c", script], {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env["PATH"],
        GITHUB_API_URL: origin,
        GITHUB_REPOSITORY: "acme/notes",
        GITHUB_RUN_ID: "77",
        GH_TOKEN: TOKEN,
        ...env,
      },
    });

    const [stdout, stderr, status] = await Promise.all([
      text(child.stdout),
      text(child.stderr),
      new Promise<number | null>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
      }),
    ]);

    expect(stdout + stderr).not.toContain(TOKEN);

    return { status, stdout, stderr };
  };

  const setRollbacks = (answer: Answer) => {
    answers.set(`${ROLLBACKS}?per_page=100`, answer);
  };

  const UNREADABLE =
    "::error::Nothing was deployed. GitHub gave no answer that this step can read. Run this job again.\n";

  it.each([
    ["no rollback", []],
    ["a rollback that finished before this run was made", [rollback()]],
    ["a rollback on another branch", [rollback({ head_branch: "fix", updated_at: AFTER })]],
    ["a rollback with no branch", [rollback({ head_branch: null, updated_at: AFTER })]],
    ["a run of another event", [rollback({ event: "push", updated_at: AFTER })]],
  ])("goes on with %s", async (_, runs) => {
    setRollbacks(listOf(...runs));

    expect(await runGuard()).toEqual({ status: 0, stdout: "", stderr: "" });
    expect(asked).toEqual(
      [RUNS, `${ROLLBACKS}?per_page=100`].map((path) => ({
        path,
        authorization: `Bearer ${TOKEN}`,
      })),
    );
  });

  it.each([
    ["made after this run", { created_at: AFTER, updated_at: AFTER }],
    ["made before this run and ended after it", { updated_at: AFTER }],
    ["that ended in the same second", { updated_at: CREATED }],
    ["that failed after this run", { conclusion: "failure", updated_at: AFTER }],
    ["that was cancelled after this run", { conclusion: "cancelled", updated_at: AFTER }],
  ])("stops for a rollback %s, and names it", async (_, changes) => {
    setRollbacks(listOf(rollback(), rollback(changes)));

    const { status, stdout } = await runGuard();

    expect(status).toBe(1);
    expect(stdout).toBe(
      `::error::Nothing was deployed. A rollback ended after this run began: ${LINK} Push a new commit.\n`,
    );
  });

  it.each(["queued", "in_progress", "waiting", "pending", "requested", null])(
    "stops for a rollback with the status %s, also with an old time",
    async (state) => {
      setRollbacks(listOf(rollback({ status: state, conclusion: null })));

      const { status, stdout } = await runGuard();

      expect(status).toBe(1);
      expect(stdout).toBe(
        `::error::Nothing was deployed. A rollback is not finished: ${LINK} After it, push a new commit.\n`,
      );
    },
  );

  it("stops for a rollback on the second page", async () => {
    const second = `${ROLLBACKS}?per_page=100&page=2`;

    setRollbacks({ ...listOf(rollback()), next: second });
    answers.set(second, listOf(rollback({ updated_at: AFTER })));

    const { status, stdout } = await runGuard();

    expect(status).toBe(1);
    expect(stdout).toContain(LINK);
  });

  describe.each([RUNS, `${ROLLBACKS}?per_page=100`])("with a bad answer of %s", (path) => {
    it.each([500, 404, 403])("stops on HTTP %i", async (code) => {
      answers.set(path, { ...answers.get(path)!, status: code });

      const { status, stdout } = await runGuard();

      expect(status).toBe(1);
      expect(stdout).toBe(
        `::error::Nothing was deployed. GitHub answered ${code}. Run this job again.\n`,
      );
    });

    it.each([
      ["no JSON, with the token in it", `Bearer ${TOKEN}`],
      ["null", "null"],
      ["no field", "{}"],
    ])("stops on a body with %s", async (_, body) => {
      answers.set(path, { text: body });

      expect(await runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });
    });
  });

  it.each([undefined, null, "", "soon", 5, "2026-13-40T10:00:00Z"])(
    "stops when a time is %j, of this run or of the rollback",
    async (time) => {
      answers.set(RUNS, madeAt(time));

      expect(await runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });

      answers.set(RUNS, madeAt(CREATED));
      setRollbacks(listOf(rollback({ updated_at: time })));

      expect(await runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });
    },
  );

  it.each(["head_branch", "event"])("stops when a run has no %s", async (field) => {
    setRollbacks(listOf(rollback({ [field]: undefined })));

    expect(await runGuard()).toEqual({ status: 1, stdout: UNREADABLE, stderr: "" });
  });

  it("stops when GitHub cannot be reached", async () => {
    expect(await runGuard({ GITHUB_API_URL: "http://127.0.0.1:1" })).toEqual({
      status: 1,
      stdout: UNREADABLE,
      stderr: "",
    });
  });

  it("does not show a token that a header cannot hold", async () => {
    expect(await runGuard({ GH_TOKEN: `${TOKEN}\n${TOKEN}` })).toEqual({
      status: 1,
      stdout: UNREADABLE,
      stderr: "",
    });
  });
});
