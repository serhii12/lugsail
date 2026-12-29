import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import { Schema } from "effect";
import { expect } from "vite-plus/test";
import { parse } from "yaml";

const TOKEN = "made-up-token-of-this-test";

export const RUNS = "/repos/acme/notes/actions/runs/77";

export const pageOf = (page: number) =>
  `/repos/acme/notes/actions/workflows/rollback.yml/runs?per_page=100&page=${page}`;

export const LINK = "https://github.example/acme/notes/actions/runs/5";

export const CREATED = "2026-03-02T10:00:00Z";
export const BEFORE = "2026-03-02T09:59:59Z";
export const AFTER = "2026-03-02T10:00:01Z";

export const UNREADABLE =
  "::error::Nothing was deployed. GitHub gave no answer that this step can read. Run this job again.\n";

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

export interface Answer {
  readonly status?: number;
  readonly text: string;
  readonly fault?: "hangs" | "breaks off";
}

export interface Run {
  readonly head_branch?: string | number | object | null | undefined;
  readonly event?: string | number | object | null | undefined;
  readonly status?: string | null;
  readonly conclusion?: string | null;
  readonly created_at?: string;
  readonly updated_at?: string | number | ReadonlyArray<string> | null | undefined;
}

export const rollback = (changes: Run = {}) => ({
  html_url: LINK,
  head_branch: "main",
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
  created_at: "2026-03-02T09:00:00Z",
  updated_at: BEFORE,
  ...changes,
});

export const listOf = (...runs: ReadonlyArray<Run>): Answer => ({
  text: JSON.stringify({ total_count: runs.length, workflow_runs: runs }),
});

export const partOf = (total: number, ...runs: ReadonlyArray<Run>): Answer => ({
  text: JSON.stringify({ total_count: total, workflow_runs: runs }),
});

export const HUNDRED = Array.from({ length: 100 }, () => rollback());

export const madeAt = (time: Run["updated_at"]): Answer => ({
  text: JSON.stringify({ created_at: time }),
});

const preload = (code: string) => ({
  NODE_OPTIONS: `--import data:text/javascript,${encodeURIComponent(code)}`,
});

const QUICK_PAUSE = preload(`
  const { setTimeout: wait } = globalThis;
  globalThis.setTimeout = (run, ms, ...rest) => wait(run, ms === 2000 ? 50 : ms, ...rest);
`);

// Each limit and pause of the script ends 20 times sooner, and is written to stderr.
export const FAST_CLOCK = preload(`
  const { setTimeout: wait, AbortSignal: { timeout } } = globalThis;
  globalThis.setTimeout = (run, ms, ...rest) => {
    if (ms === 2000) console.error("pause " + ms);
    return wait(run, ms / 20, ...rest);
  };
  AbortSignal.timeout = (ms) => {
    console.error("limit " + ms);
    return timeout.call(AbortSignal, ms / 20);
  };
  const { now } = Date;
  const start = now();
  Date.now = () => start + (now() - start) * 20;
`);

export type RollbackRuns = Awaited<ReturnType<typeof startRollbackRuns>>;

export const startRollbackRuns = async () => {
  const answers = new Map<string, Answer>([
    [RUNS, madeAt(CREATED)],
    [pageOf(1), listOf()],
  ]);

  const firstAnswers = new Map<string, Answer>();
  const asked: string[] = [];
  const headers: { accept: string | undefined; authorization: string | undefined }[] = [];

  const server = createServer((request, response) => {
    const path = request.url ?? "";
    const { accept, authorization } = request.headers;

    const answer: Answer = firstAnswers.get(path) ??
      answers.get(path) ?? { status: 404, text: "{}" };

    firstAnswers.delete(path);
    asked.push(path);
    headers.push({ accept, authorization });

    if (answer.fault === "breaks off") {
      response.destroy();
    } else if (answer.fault === undefined) {
      response.statusCode = answer.status ?? 200;
      response.end(answer.text);
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))(
    server.address(),
  );

  return {
    answers,
    firstAnswers,
    asked,
    headers,
    token: TOKEN,
    runGuard: async (env: Readonly<Record<string, string | undefined>> = {}) => {
      const child = spawn("bash", ["-e", "-c", script], {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env["PATH"],
          GITHUB_API_URL: `http://127.0.0.1:${port}`,
          GITHUB_REPOSITORY: "acme/notes",
          GITHUB_RUN_ID: "77",
          GH_TOKEN: TOKEN,
          ...QUICK_PAUSE,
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
    },
    stop: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
    },
  };
};
