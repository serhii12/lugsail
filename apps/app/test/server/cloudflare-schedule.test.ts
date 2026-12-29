import { Effect, Layer, Schema } from "effect";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CRON } from "../../cloudflare.config.ts";
import { cloudflareJobs } from "../../hosting/cloudflare/jobs.ts";
import { releaseCheck } from "../../hosting/cloudflare/release-check.ts";
import type { HostEnv } from "../../hosting/host.ts";
import { JOB_SCHEDULE } from "../../settings.ts";
import { publicArea } from "../../src/server/app/areas.ts";
import { serveJson } from "../../src/server/app/door.ts";
import type { AppEnv } from "../../src/server/app/env.ts";
import { createJobRunner, readyJobs } from "../../src/server/app/jobs.ts";
import { jobRoutes } from "../../src/server/app/routes/jobs.ts";
import { createShell } from "../../src/server/app/shell.ts";
import { action, implement, noInput } from "../../src/server/business/action/action.ts";
import { SessionStore } from "../../src/server/business/auth/auth.ts";
import { memorySessionStore } from "../../src/server/business/auth/internal/stores/memory.ts";
import {
  implementJob,
  job,
  JobWake,
  newJob,
  StepFailed,
} from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import {
  DatabaseProbe,
  type DatabaseProbeContract,
} from "../../src/server/foundation/database-probe.ts";
import { newPublicId, PublicId } from "../../src/server/foundation/ids.ts";
import { runOnce } from "../support/jobs.ts";
import { captureEvents } from "../support/logs.ts";
import { Ai, makeReport, memoryReports, reportJob } from "../support/reports.ts";
import { memoryServices, testEnv } from "../support/server.ts";

const TOPIC = "Marked-Topic";

const OFF = { signIn: false, botCheck: false, email: false, payments: false };

const held = (events: ReturnType<typeof captureEvents>) =>
  events
    .text()
    .split("\n")
    .filter((line) => line.includes('"job_outcome":"not-ready"'));

const keepNote = job({
  name: "keep_note",
  does: "Keep a note, in a step that fits in the run after a request.",
  input: noInput,
  steps: { keep: { output: Schema.Null, timeoutMs: 25_000 } },
});

const noteJob = implementJob(keepNote, { keep: () => Effect.succeed(null) });

const jobsHere = [...readyJobs, reportJob, noteJob];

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
        const from = { cause: reportId, now: Date.now() };
        const added = newJob(makeReport, { reportId, topic }, from);

        yield* JobStore.use((store) => store.add([added, newJob(keepNote, {}, from)]));
        yield* JobWake.use((wake) => wake.soon);

        return { jobId: added.id };
      }),
  },
);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const start = (
  sessions = memorySessionStore(),
  answer: Effect.Effect<string, StepFailed> = Effect.succeed("Marked answer"),
  check: DatabaseProbeContract["check"] = Effect.succeed("ready"),
) => {
  const background: Promise<unknown>[] = [];
  const ai = Layer.succeed(Ai)({ ask: () => answer });
  const probe = Layer.succeed(DatabaseProbe)({ check });

  const services = Layer.merge(
    Layer.mergeAll(memoryServices(sessions)(), memoryReports(), ai),
    probe,
  );

  const host = { services: () => services, email: null, payments: null, tracing: null };

  const jobs = cloudflareJobs({
    run: createJobRunner(host, jobsHere),
    isReady: releaseCheck(host.services, OFF),
  });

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
    order: async (extra: Partial<HostEnv> = {}) => {
      const response = await app.request(
        "/api/public/reports",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ topic: TOPIC }),
        },
        { ...testEnv(), ...extra },
        context,
      );

      return response.json<{ jobId: string }>();
    },
    see: async (jobId: string) =>
      (await app.request(`/api/public/jobs?id=${jobId}`, {}, testEnv())).json(),
    kicked: () => Promise.all(background),
    tick: (extra: Partial<HostEnv> = {}) =>
      app.request("/api/cron", { method: "POST" }, { ...testEnv(), ...extra }),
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
    const run = createJobRunner(host, jobsHere);

    await runOnce(run);

    expect(events.errors()).toEqual([
      expect.objectContaining({ job_outcome: "run-broke", error_name: "TypeError" }),
    ]);
  });

  it.each(["schema-behind", "unsafe-role"] as const)(
    "run no job while the database is %s, and run them once it is ready",
    async (state) => {
      vi.useFakeTimers({ toFake: ["Date"], now: 0 });

      const events = captureEvents();
      let answer: "ready" | "schema-behind" | "unsafe-role" = state;

      const { order, see, kicked, tick } = start(
        memorySessionStore(),
        undefined,
        Effect.sync(() => answer),
      );

      const { jobId } = await order();

      await kicked();
      await tick();

      expect(events.text()).not.toContain('"job_name"');
      expect(held(events)).toEqual([
        expect.stringContaining(`"database":"${state}","settings":"ready"`),
        expect.stringContaining(`"database":"${state}","settings":"ready"`),
      ]);
      // Cloudflare Issues reads only errors, and nobody else says that the jobs stand still.
      expect(events.errors()).toHaveLength(2);
      expect(await see(jobId)).toMatchObject({ status: "waiting" });

      answer = "ready";
      vi.setSystemTime(1_000);
      await tick();

      expect(await see(jobId)).toMatchObject({ status: "done" });
    },
  );

  it("run no job while a setting is empty, and say which one", async () => {
    const events = captureEvents();
    const { order, see, kicked, tick } = start();
    const { jobId } = await order({ APP_ORIGIN: "" });

    await kicked();
    await tick({ APP_ORIGIN: "" });

    expect(events.text()).not.toContain('"job_name"');
    expect(held(events)).toEqual([
      expect.stringContaining('"database":"ready","settings":"APP_ORIGIN is empty"'),
      expect.stringContaining('"database":"ready","settings":"APP_ORIGIN is empty"'),
    ]);
    expect(await see(jobId)).toMatchObject({ status: "waiting" });
  });

  it("stop the start-up when nothing runs one of them", () => {
    const host = { services: memoryServices(), email: null, payments: null, tracing: null };

    expect(() => createJobRunner(host, readyJobs)).toThrow("make_report");
  });
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MIDNIGHT = Date.UTC(2026, 11, 26);

const hourlyTick = (hour: number): number =>
  MIDNIGHT + hour * HOUR + Number(CRON.hourly.split(" ")[0]) * MINUTE;

const periodic = readyJobs.flatMap(({ job: { name, everyMinutes } }) =>
  everyMinutes === undefined ? [] : [{ name, everyMinutes }],
);

describe("jobs that wake up each hour", () => {
  it("run each job that starts itself once in its period, also when a tick is early or late", async () => {
    const events = captureEvents();
    const { tick } = start();

    vi.useFakeTimers({ toFake: ["Date"] });

    const tickAt = Effect.fn(function* (hour: number) {
      vi.setSystemTime(hourlyTick(hour) + (hour % 2 === 0 ? 1 : -1) * 10 * MINUTE);
      yield* Effect.promise(() => Promise.resolve(tick()));
    });

    await Effect.runPromise(Effect.forEach(Array.from({ length: 48 }).keys(), tickAt));

    const mine = periodic.filter(
      ({ name, everyMinutes }) => name !== "repair_orders" && everyMinutes >= 60,
    );

    const runs = (name: string) => events.text().split(`"job_name":"${name}"`).length - 1;

    expect(mine.length).toBeGreaterThan(0);
    expect(mine.map(({ name }) => [name, runs(name)])).toEqual(
      mine.map(({ name, everyMinutes }) => [name, (48 * 60) / everyMinutes]),
    );
  });

  it("start a new job right after the answer, and try a step again on the next tick", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: hourlyTick(9) - 20 * MINUTE });

    const events = captureEvents();
    const busy = new StepFailed({ outcome: "retry", code: "ai-busy" });
    let turn = 0;

    const { order, see, kicked, tick } = start(
      memorySessionStore(),
      Effect.suspend(() => {
        turn += 1;

        return turn === 1 ? Effect.fail(busy) : Effect.succeed("Marked answer");
      }),
    );

    const { jobId } = await order();

    await kicked();
    expect(events.text()).toMatch(/"job_name":"keep_note".*"job_outcome":"done"/u);

    vi.setSystemTime(hourlyTick(9));
    await tick();
    expect(await see(jobId)).toMatchObject({ status: "waiting", step: "ask_ai" });

    vi.setSystemTime(hourlyTick(10));
    await tick();
    expect(await see(jobId)).toMatchObject({ status: "done" });
  });

  it("are never too rare for a job that starts itself", () => {
    const minutes = JOB_SCHEDULE === "hourly" ? 60 : 1;

    expect(periodic.filter(({ everyMinutes }) => everyMinutes < minutes)).toEqual([]);
  });
});
