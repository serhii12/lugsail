import { Effect, Layer, Option } from "effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { withConnection } from "../../database/postgres/connect.ts";
import { readSettings } from "../../hosting/own-server/env.ts";
import { openServer } from "../../hosting/own-server/server.ts";
import { resendEmail } from "../../src/server/app/email.ts";
import { readyJobs } from "../../src/server/app/jobs.ts";
import { newMailJob } from "../../src/server/business/email/email.ts";
import { postgresJobStore } from "../../src/server/business/jobs/internal/stores/postgres.ts";
import type { JobView } from "../../src/server/business/jobs/jobs.ts";
import { JobStore } from "../../src/server/business/jobs/store.ts";
import type { PublicId } from "../../src/server/foundation/ids.ts";
import { postgresClient } from "../../src/server/foundation/postgres.ts";
import { captureEvents } from "../support/logs.ts";
import { mailTo, reportReady, type Send } from "../support/mails.ts";
import { createPostgres } from "../support/postgres.ts";

// Longer than `until` waits: real servers on a real database are slow on a machine with two cores.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let database: Awaited<ReturnType<typeof createPostgres>>;
let opened: Array<ReturnType<typeof openServer>>;
let events: ReturnType<typeof captureEvents>;

beforeEach(async () => {
  database = await createPostgres();
  opened = [];
  events = captureEvents();
});

afterEach(async () => {
  await Promise.all(opened.map(({ close }) => close()));
  vi.restoreAllMocks();
  await database.dispose();
});

const SENDER = { from: "hello@mail.harbor.example", replyTo: null };
const accepted = () => Response.json({ id: "sent" });

// A container of the app. Every address of its API wakes the jobs, as an action does after a change. Null
// is for a release that sends no mail.
const container = (send: Send | null) => {
  const server = openServer({
    program: {
      mode: "production",
      email: send === null ? null : resendEmail(SENDER, send),
      payments: null,
      jobs: readyJobs,
      appOn: ({ wakeJobs }) => ({
        fetch: (_request, env) => {
          wakeJobs?.(env, {
            get executionCtx(): never {
              throw new Error("This host has none.");
            },
          });

          return new Response();
        },
      }),
    },
    settings: readSettings({ DATABASE_URL: database.app, RESEND_API_KEY: "re_marked" }),
    files: { fetch: () => Promise.resolve(new Response(null, { status: 404 })) },
    tracing: null,
  });

  opened.push(server);

  return {
    ...server,
    wake: () => server.answer(new Request("http://localhost/api/change"), "127.0.0.1"),
  };
};

const inStore = <A>(use: (store: JobStore["Service"]) => Effect.Effect<A>): Promise<A> =>
  Effect.runPromise(
    JobStore.use(use).pipe(
      Effect.provide(
        postgresJobStore.pipe(Layer.provide(Layer.orDie(postgresClient(database.app)))),
      ),
    ),
  );

const addMails = async (count: number): Promise<ReadonlyArray<PublicId>> => {
  const jobs = Array.from({ length: count }, (_each, index) =>
    newMailJob(reportReady, mailTo(), { cause: `order-${index}`, now: Date.now() }),
  );

  await inStore((store) => store.add(jobs));

  return jobs.map(({ id }) => id);
};

const viewsOf = (ids: ReadonlyArray<PublicId>): Promise<ReadonlyArray<JobView>> =>
  inStore((store) => Effect.forEach(ids, (id) => Effect.map(store.find(id), Option.getOrThrow)));

const statusesOf = async (ids: ReadonlyArray<PublicId>) =>
  (await viewsOf(ids)).map(({ status }) => status).toSorted();

const inDatabase = <A>(use: (sql: SqlClient) => Effect.Effect<A, SqlError>): Promise<A> =>
  withConnection(database.owner, use);

// As if the wait before the next try was over.
const skipWait = () =>
  inDatabase((sql) => sql`UPDATE jobs SET run_after = now() - interval '1 second'`);

const until = (check: () => Promise<void> | void) => vi.waitFor(check, { timeout: 15_000 });

const keyOf = (init: Parameters<Send>[1]): string =>
  new Headers(init.headers).get("idempotency-key") ?? "";

describe("two containers on one database, as in a deploy", () => {
  it("send each mail once, while both work", async () => {
    const both = Promise.withResolvers<void>();
    const senders = new Set<string>();
    const keys: string[] = [];

    // Nobody goes on before each of the two holds a mail, so neither can do all the work.
    const sendAs =
      (name: string): Send =>
      async (_url, init) => {
        keys.push(keyOf(init));
        senders.add(name);

        if (senders.size === 2) {
          both.resolve();
        }

        await both.promise;

        return accepted();
      };

    const ids = await addMails(12);

    for (const name of ["old", "new"]) {
      container(sendAs(name)).startJobs();
    }

    await until(async () => expect(new Set(await statusesOf(ids))).toEqual(new Set(["done"])));
    expect([keys.length, new Set(keys).size, senders.size]).toEqual([12, 12, 2]);
  });

  it("leave a step that the old one cannot run to the new one, and use up no try", async () => {
    const [id] = await addMails(1);
    const send = vi.fn<Send>(async () => accepted());

    const old = container(null);

    old.startJobs();
    await until(() => expect(events.text()).toContain('"job_code":"mail-is-off"'));
    // The old one takes no more work, as when a deploy stops it. A run that goes on could take the step
    // again, and put it back for a minute.
    await old.finishJobs();
    await skipWait();
    container(send).startJobs();

    await until(async () => expect(await statusesOf([id!])).toEqual(["done"]));
    expect(send).toHaveBeenCalledOnce();
    expect(events.text()).not.toContain('"job_tries":2');
  });
});

describe("the jobs of the own server", () => {
  it("start by themselves, the daily ones too", async () => {
    container(null).startJobs();

    const names = [
      "purge_idempotency_keys",
      "purge_jobs",
      "purge_orders",
      "purge_sessions",
      "purge_sign_ins",
      "repair_orders",
    ];

    await until(async () =>
      expect(
        await inDatabase((sql) => sql`SELECT name FROM jobs WHERE status = 'done' ORDER BY name`),
      ).toEqual(names.map((name) => ({ name }))),
    );
  });

  it("start right after a change, and the mail carries the key of this host", async () => {
    const send = vi.fn<Send>(async () => accepted());
    const { wake } = container(send);
    const ids = await addMails(3);

    await wake();
    await until(async () => expect(await statusesOf(ids)).toEqual(["done", "done", "done"]));
    expect(new Headers(send.mock.calls[0]?.[1].headers).get("authorization")).toBe(
      "Bearer re_marked",
    );
  });
});

// Resend that holds each mail until `go`, and says how many it holds.
const slowResend = () => {
  const go = Promise.withResolvers<void>();
  const signals: Array<AbortSignal | undefined> = [];
  const keys: string[] = [];

  const send: Send = async (_url, init) => {
    signals.push(init.signal);
    keys.push(keyOf(init));

    const cut = Promise.withResolvers<never>();

    init.signal?.addEventListener("abort", () => cut.reject(new Error("Cut off")), { once: true });
    await Promise.race([go.promise, cut.promise]);

    return accepted();
  };

  return { go: go.resolve, signals, keys, send };
};

describe("a server that stops", () => {
  it("lets the steps that run end, and starts no other", async () => {
    const { go, keys, send } = slowResend();
    const { startJobs, finishJobs, wake } = container(send);
    const ids = await addMails(6);

    startJobs();
    await until(() => expect(keys).toHaveLength(3));

    const finished = finishJobs();

    await wake();
    go();
    await finished;

    expect(keys).toHaveLength(3);
    expect(await statusesOf(ids)).toEqual([
      "done",
      "done",
      "done",
      "waiting",
      "waiting",
      "waiting",
    ]);
  });

  it("gives back a step that takes too long, and the next one sends it with the same key", async () => {
    const { keys, signals, send } = slowResend();
    const { startJobs, close } = container(send);
    const [id] = await addMails(1);

    startJobs();
    await until(() => expect(keys).toHaveLength(1));
    await close();

    expect(signals[0]?.aborted).toBe(true);
    expect(await viewsOf([id!])).toMatchObject([{ status: "waiting", step: "send_mail" }]);
    expect(events.text()).toContain('"job_code":"host-stopped"');
    expect(events.text()).not.toContain("run-broke");

    const next = vi.fn<Send>(async () => accepted());

    await skipWait();
    container(next).startJobs();
    await until(async () => expect(await statusesOf([id!])).toEqual(["done"]));
    expect(next.mock.calls.map(([, init]) => keyOf(init))).toEqual(keys);
  });
});
