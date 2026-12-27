import { Effect, Layer, Schema } from "effect";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { cloudflareJobs } from "../../hosting/cloudflare/jobs.ts";
import { publicArea } from "../../src/server/app/areas.ts";
import { serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { createJobRunner, readyJobs } from "../../src/server/app/jobs.ts";
import { jobRoutes } from "../../src/server/app/routes/jobs.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { action, implement } from "../../src/server/business/action/action.ts";
import { SessionStore } from "../../src/server/business/auth/auth.ts";
import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import { JobWake, newJob, StepFailed } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import { newPublicId, PublicId } from "../../src/server/foundation/ids.ts";
import { runOnce } from "../support/jobs.ts";
import { captureEvents } from "../support/logs.ts";
import { Ai, makeReport, memoryReports, reportJob } from "../support/reports.ts";
import { memoryServices, testEnv } from "../support/server.ts";

const TOPIC = "Marked-Topic";

const { startReport } = implement(
  {
    startReport: action({
      name: "start_report",
      does: "Start a report about a topic.",
      allowed: "anyone",
      input: Schema.Struct({ topic: Schema.String.check(Schema.isMaxLength(20)) }),
      output: Schema.Struct({ jobId: PublicId }),
      refuses: [],
    }),
  },
  {
    startReport: (_call, { topic }) =>
      Effect.gen(function* () {
        const reportId = newPublicId();
        const added = newJob(makeReport, { reportId, topic }, { cause: reportId, now: Date.now() });

        yield* JobStore.use((store) => store.add([added]));
        yield* JobWake.use((wake) => wake.soon);

        return { jobId: added.id };
      }),
  },
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// The app on Cloudflare, with a report that anyone may order. The AI step may take two minutes.
const start = (
  sessions = memorySessionStore(),
  answer: Effect.Effect<string, StepFailed> = Effect.succeed("Marked answer"),
) => {
  const background: Promise<unknown>[] = [];
  const ai = Layer.succeed(Ai)({ ask: () => answer });
  const services = Layer.mergeAll(memoryServices(sessions)(), memoryReports(), ai);
  const host = { services: () => services, email: null, payments: null, tracing: null };
  const jobs = cloudflareJobs(createJobRunner(host, [...readyJobs, reportJob]));

  const cron = { cron: "* * * * *", scheduledTime: 0, noRetry: () => {} };

  const api = new Hono<AppEnv>()
    .route(
      "/public",
      publicArea(null)
        .route("/jobs", jobRoutes)
        .post("/reports", serveJson(startReport, { respond: (c, made) => c.json(made, 201) })),
    )
    .post("/cron", async (c) => {
      await jobs.scheduled(cron, c.env);

      return c.body(null, 204);
    });

  const app = createShell(
    { ...host, signIn: null, botCheck: null, wakeJobs: jobs.wake, callerAddress: () => undefined },
    api,
  );

  const context = {
    waitUntil: (work: Promise<unknown>) => void background.push(work),
    passThroughOnException: () => {},
    props: {},
  };

  return {
    order: async () => {
      const response = await app.request(
        "/api/public/reports",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ topic: TOPIC }),
        },
        testEnv(),
        context,
      );

      return response.json<{ jobId: string }>();
    },
    see: async (jobId: string) =>
      (await app.request(`/api/public/jobs?id=${jobId}`, {}, testEnv())).json(),
    kicked: () => Promise.all(background),
    tick: () => app.request("/api/cron", { method: "POST" }, testEnv()),
  };
};

describe("jobs on Cloudflare", () => {
  it("start right after the answer, and the slow step runs on the schedule", async () => {
    const events = captureEvents();
    const { order, see, kicked, tick } = start();
    const { jobId } = await order();

    await kicked();
    expect(await see(jobId)).toEqual({
      id: jobId,
      status: "waiting",
      step: "ask_ai",
      failure: null,
    });

    await tick();
    expect(await see(jobId)).toMatchObject({ status: "done", step: null });

    // One line for each step, and nothing in it that a caller sent, that a step made, or that opens the job.
    expect(events.text()).toContain('"job_step":"ask_ai"');
    expect([TOPIC, "Marked answer", jobId].filter((text) => events.text().includes(text))).toEqual(
      [],
    );
  });

  it("start by themselves once in each period, and one that breaks stops no other", async () => {
    const events = captureEvents();

    const broken = Layer.effect(SessionStore)(
      SessionStore.use((store) =>
        Effect.succeed({ ...store, purgeSessions: () => Effect.die(new TypeError("no")) }),
      ),
    ).pipe(Layer.provide(memorySessionStore()));

    const { tick } = start(broken);

    const runs = () =>
      ["purge_sessions", "purge_sign_ins", "purge_idempotency_keys", "purge_jobs"].map(
        (name) => events.text().split(`"job_name":"${name}"`).length - 1,
      );

    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 26, 9, 0) });
    await tick();
    vi.setSystemTime(Date.UTC(2026, 11, 26, 9, 0, 10));
    await tick();
    expect(runs()).toEqual([1, 1, 1, 1]);
    expect(events.text()).toContain('"error_name":"TypeError"');
    // It is tried again, so nobody has to look yet.
    expect(events.errors()).toEqual([]);

    vi.setSystemTime(Date.UTC(2026, 11, 26, 10, 0));
    await tick();
    expect(runs()).toEqual([2, 2, 2, 1]);
  });

  it("write an error when one fails for good, because Cloudflare Issues reads only those", async () => {
    const events = captureEvents();
    const refused = new StepFailed({ outcome: "give-up", code: "ai-refused" });
    const { order, tick } = start(memorySessionStore(), Effect.fail(refused));

    await order();
    await tick();

    expect(events.errors()).toEqual([
      expect.objectContaining({ job_step: "ask_ai", job_failed: true, job_code: "ai-refused" }),
    ]);
  });

  it("write an error when the run itself breaks", async () => {
    const events = captureEvents();
    const ai = Layer.succeed(Ai)({ ask: () => Effect.succeed("") });
    const broken = Layer.effectDiscard(Effect.die(new TypeError("no")));
    const services = () => Layer.mergeAll(memoryServices()(), memoryReports(), ai, broken);
    const host = { services, email: null, payments: null, tracing: null };
    const run = createJobRunner(host, [...readyJobs, reportJob]);

    await runOnce(run);

    expect(events.errors()).toEqual([
      expect.objectContaining({ job_outcome: "run-broke", error_name: "TypeError" }),
    ]);
  });

  it("stop the start-up when nothing runs one of them", () => {
    const host = { services: memoryServices(), email: null, payments: null, tracing: null };

    expect(() => createJobRunner(host, readyJobs)).toThrow("make_report");
  });
});
